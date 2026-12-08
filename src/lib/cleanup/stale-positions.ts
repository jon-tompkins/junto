// One-time cleanup of open positions that the read-path fixes do not rewrite.
//
// Retweet evidence uses isPureRetweet (src/lib/twitter/tweet-flags.ts) and the
// mention matcher in src/lib/synthesis/tweet-stance.ts. Pre-listing prices use
// isUnpricedCall (src/lib/instruments.ts). Duplicate themes use comparisonKey,
// displayTicker, and prefersThemeRow (src/lib/positions/theme-keys.ts).
// Closed source_call_outcomes are not retweet-edited; pre-listing closes are
// marked unscored the same way presentClosedCall / clean-nonticker-prices do.

import { LISTING_DATES, canonicalTicker, isUnpricedCall } from '../instruments';
import { comparisonKey, displayTicker, prefersThemeRow, type ThemeFields } from '../positions/theme-keys';
import { clearStance, isReservedProfileKey } from '../synthesis/supports';
import { textMentionsAsset } from '../synthesis/tweet-stance';
import { isPureRetweet } from '../twitter/tweet-flags';

export const CLEANUP_BACKUP_TABLES = {
  retweets: 'cleanup_backup_20261208_retweets',
  prelisting: 'cleanup_backup_20261208_prelisting',
  themes: 'cleanup_backup_20261208_themes',
} as const;

export type CleanupStep = keyof typeof CLEANUP_BACKUP_TABLES;

const PRICE_FIELDS = [
  'entry_price',
  'mark_price',
  'mark_return_pct',
  'benchmark_return_pct',
  'mark_alpha_pct',
  'pre_move_pct',
  'pre_move_z',
] as const;

const SAMPLE_LIMIT = 8;

export interface CleanupTweet {
  source_id: string;
  twitter_id: string;
  content?: string | null;
  posted_at: string;
  is_retweet?: boolean | null;
  raw_data?: unknown;
}

export interface RawPosition {
  source_id: string;
  ticker: string;
  stance?: string | null;
  since?: string | null;
  last_mentioned?: string | null;
  mentions?: number | string | null;
  conviction?: number | string | null;
  conviction_mentions?: number | string | null;
  note?: string | null;
  entry_price?: number | string | null;
  entry_at?: string | null;
  entry_tweet_id?: string | null;
  target_price?: number | string | null;
  aliases?: unknown;
  asset_class?: string | null;
  updated_at?: string | null;
  created_at?: string | null;
  mark_price?: number | string | null;
  mark_return_pct?: number | string | null;
  benchmark_return_pct?: number | string | null;
  mark_alpha_pct?: number | string | null;
  pre_move_pct?: number | string | null;
  pre_move_z?: number | string | null;
  is_reaction?: boolean | null;
  marked_at?: string | null;
  evidence?: unknown;
}

export interface ProfilePositions {
  source_id: string;
  positions: Record<string, unknown> | null;
  /** Read at plan time. Apply writes the blob only when this still matches. */
  last_updated?: string | null;
}

export interface ClosedCall {
  id: string;
  source_id: string;
  ticker: string;
  stance?: string | null;
  outcome?: string | null;
  entry_date?: string | null;
  exit_date?: string | null;
  close_reason?: string | null;
  entry_price?: number | string | null;
  exit_price?: number | string | null;
  return_pct?: number | string | null;
  alpha_pct?: number | string | null;
  benchmark_return_pct?: number | string | null;
  pre_move_pct?: number | string | null;
  pre_move_z?: number | string | null;
  is_reaction?: boolean | null;
}

export interface CleanupInput {
  tableRows: RawPosition[];
  profiles: ProfilePositions[];
  tweets: CleanupTweet[];
  outcomes: ClosedCall[];
}

export interface PositionWrite {
  source_id: string;
  ticker: string;
  stance: string;
  since: string | null;
  last_mentioned: string | null;
  mentions: number;
  conviction: number | null;
  conviction_mentions: number | null;
  note: string | null;
  entry_price: number | null;
  entry_at: string | null;
  entry_tweet_id: string | null;
  target_price: number | null;
  aliases: string[] | null;
  asset_class: string | null;
  created_at: string | null;
  mark_price: number | null;
  mark_return_pct: number | null;
  benchmark_return_pct: number | null;
  mark_alpha_pct: number | null;
  pre_move_pct: number | null;
  pre_move_z: number | null;
  is_reaction: boolean | null;
  marked_at: string | null;
}

interface Key {
  source_id: string;
  ticker: string;
}

interface BackupLists {
  positions: Key[];
  profiles: string[];
  outcomes: string[];
  written: Key[];
}

export interface CleanupPlan {
  retweetDrops: Array<{ source_id: string; ticker: string; stance: string; reason: string }>;
  retweetReanchors: Array<{ source_id: string; ticker: string; stance: string; entry_at: string; entry_tweet_id: string; since: string | null; reason: string }>;
  /** Retweet anchor, but the only same-direction own mentions are from a previous run. Not written. */
  reanchorSkipped: Array<{ source_id: string; ticker: string; stance: string; since: string | null; reason: string }>;
  /** Would drop, but the row has a thesis note. Not written. */
  needsReview: Array<{ source_id: string; ticker: string; stance: string; note: string; reason: string }>;
  closedLogs: Array<{ id: string; source_id: string; ticker: string; outcome: string | null; reason: string }>;
  prelistingOpens: Array<{ source_id: string; ticker: string; stance: string; since: string | null; reason: string }>;
  prelistingClosed: Array<{ id: string; source_id: string; ticker: string; outcome: string | null; entry_date: string | null; reason: string }>;
  themeMerges: Array<{ source_id: string; canonical: string; dropped: string[]; stance: string; since: string | null; last_mentioned: string | null; reason: string }>;
  deletePositions: Array<Key & { step: CleanupStep }>;
  upsertPositions: Array<PositionWrite & { step: CleanupStep }>;
  outcomeUnscores: string[];
  profileWrites: Array<{ source_id: string; positions: Record<string, unknown>; last_updated: string | null }>;
  backup: Record<CleanupStep, BackupLists>;
  summary: {
    retweets_removed: number;
    retweets_reanchored: number;
    reanchor_skipped: number;
    needs_review: number;
    retweet_closed_logged: number;
    prelisting_open_unpriced: number;
    prelisting_closed_unscored: number;
    theme_groups: number;
    theme_rows_removed: number;
    theme_rows_written: number;
    profiles_written: number;
  };
}

interface Norm extends ThemeFields {
  source_id: string;
  ticker: string;
  stance: string;
  since: string | null;
  last_mentioned: string | null;
  mentions: number;
  conviction: number | null;
  conviction_mentions: number | null;
  note: string | null;
  entry_price: number | null;
  entry_at: string | null;
  entry_tweet_id: string | null;
  target_price: number | null;
  aliases: string[];
  asset_class: string | null;
  created_at: string | null;
  mark_price: number | null;
  mark_return_pct: number | null;
  benchmark_return_pct: number | null;
  mark_alpha_pct: number | null;
  pre_move_pct: number | null;
  pre_move_z: number | null;
  is_reaction: boolean | null;
  marked_at: string | null;
  evidence: unknown;
  in_table: boolean;
  in_profile: boolean;
  profileValue: Record<string, unknown> | null;
}

interface EvidenceSubject {
  source_id: string;
  ticker: string;
  stance?: string | null;
  since: string | null;
  entry_at: string | null;
  entry_tweet_id: string | null;
  note: string | null;
  aliases: string[];
  evidence: unknown;
  entry_price: number | null;
  mark_price: number | null;
  mark_return_pct: number | null;
  benchmark_return_pct: number | null;
  mark_alpha_pct: number | null;
  pre_move_pct: number | null;
  pre_move_z: number | null;
}

type RetweetDecision =
  | { kind: 'keep' }
  | { kind: 'drop'; reason: string }
  | { kind: 'reanchor'; entry_at: string; entry_tweet_id: string; reason: string }
  | { kind: 'leave'; reason: string };

function num(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function text(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function dayOf(value: string | null | undefined): string | null {
  if (!value) return null;
  const day = value.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}

function aliasesOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

function rowKey(sourceId: string, ticker: string): string {
  return `${sourceId}\0${ticker}`;
}

/**
 * Profile JSON bookkeeping, not a position. `_supports` / `_supports_at` are
 * the retweet bucket from supports.ts. Any other key starting with `_` is
 * reserved the same way so a blob rewrite cannot drop it or score it.
 */
function isMetaProfileKey(key: string): boolean {
  const trimmed = key.trim();
  return trimmed.startsWith('_') || isReservedProfileKey(trimmed);
}

function blankBackup(): BackupLists {
  return { positions: [], profiles: [], outcomes: [], written: [] };
}

/** Words of 4+ characters also match as aliases, so "gold" hits "gold shorts". */
export function evidenceAliases(ticker: string, aliases?: readonly string[] | null): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (value: string) => {
    const trimmed = value.trim().replace(/^\$+/, '');
    if (trimmed.length < 4) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(trimmed);
  };
  for (const alias of aliases ?? []) add(alias);
  add(ticker);
  return out;
}

function tweetBlob(tweet: CleanupTweet): string {
  const parts = [tweet.content ?? ''];
  if (tweet.raw_data && typeof tweet.raw_data === 'object') {
    const raw = tweet.raw_data as Record<string, unknown>;
    for (const key of ['retweeted_tweet', 'retweetedTweet', 'retweeted_status']) {
      const nested = raw[key];
      if (!nested || typeof nested !== 'object') continue;
      const record = nested as Record<string, unknown>;
      if (typeof record.text === 'string') parts.push(record.text);
      if (typeof record.full_text === 'string') parts.push(record.full_text);
    }
  }
  return parts.join('\n');
}

function evidenceTexts(pos: { note: string | null; evidence: unknown }): string[] {
  const out: string[] = [];
  if (pos.note) out.push(pos.note);
  const evidence = pos.evidence;
  if (typeof evidence === 'string') out.push(evidence);
  else if (Array.isArray(evidence)) {
    for (const item of evidence) {
      if (typeof item === 'string') out.push(item);
      else if (item && typeof item === 'object' && typeof (item as { text?: unknown }).text === 'string') {
        out.push((item as { text: string }).text);
      }
    }
  }
  return out.map((item) => item.trim()).filter(Boolean);
}

function timeOf(value: string | null | undefined): number {
  if (!value) return Number.POSITIVE_INFINITY;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? Number.POSITIVE_INFINITY : parsed;
}

function sameInstant(a: string, b: string): boolean {
  const left = Date.parse(a);
  const right = Date.parse(b);
  if (Number.isNaN(left) || Number.isNaN(right)) return false;
  return Math.abs(left - right) < 2000;
}

function hasStoredPrice(pos: Pick<Norm, (typeof PRICE_FIELDS)[number]>): boolean {
  return PRICE_FIELDS.some((field) => pos[field] != null);
}

function clearedPrices<T extends Norm>(pos: T): T {
  const next = { ...pos };
  for (const field of PRICE_FIELDS) next[field] = null;
  next.is_reaction = null;
  next.marked_at = null;
  return next;
}

function mentionsAsset(tweet: CleanupTweet, ticker: string, aliases: string[]): boolean {
  return textMentionsAsset(tweetBlob(tweet), ticker, aliases);
}

function anchoredToRetweet(pos: EvidenceSubject, mentioning: CleanupTweet[]): boolean {
  if (pos.entry_tweet_id) {
    const hit = mentioning.find((tweet) => tweet.twitter_id === pos.entry_tweet_id);
    return hit ? isPureRetweet(hit) : false;
  }
  if (pos.entry_at) {
    if (mentioning.some((tweet) => isPureRetweet(tweet) && sameInstant(tweet.posted_at, pos.entry_at!))) return true;
    if (/^\d{4}-\d{2}-\d{2}$/.test(pos.entry_at)) {
      const onDay = mentioning.filter((tweet) => tweet.posted_at.slice(0, 10) === pos.entry_at);
      return onDay.length > 0 && onDay.every((tweet) => isPureRetweet(tweet));
    }
    return false;
  }
  const dated = mentioning.filter((tweet) => Number.isFinite(timeOf(tweet.posted_at)));
  if (!dated.length) return false;
  const earliest = dated.reduce((best, cur) => (timeOf(cur.posted_at) < timeOf(best.posted_at) ? cur : best));
  return isPureRetweet(earliest);
}

/** A thesis note is the analyst's own words. An `RT @` wrapper is retweet evidence. */
export function thesisNote(pos: { note?: string | null }): string | null {
  const note = pos.note?.trim() ?? '';
  if (!note || note.startsWith('RT @')) return null;
  return note;
}

/**
 * Same-direction own text. `clearStance` is the supports.ts reader: "adding"
 * is bullish, "short" is bearish, and a bare mention or a mixed line is neither.
 * cautious and neutral have no matching direction, so they do not keep a retweet.
 */
function sameDirectionOwn(tweet: CleanupTweet, ticker: string, aliases: string[], stance: string | null | undefined): boolean {
  if (isPureRetweet(tweet) || stance !== 'bullish' && stance !== 'bearish') return false;
  const own = tweet.content ?? '';
  if (!textMentionsAsset(own, ticker, aliases)) return false;
  return clearStance(own) === stance;
}

/** Posts on or after `since` (the current stance). With no since, posts after the last close. */
function inCurrentOpenRun(postedAt: string, since: string | null, lastClose: string | null): boolean {
  const at = timeOf(postedAt);
  if (!Number.isFinite(at)) return false;
  const sinceDay = dayOf(since);
  if (sinceDay) return at >= Date.parse(`${sinceDay}T00:00:00Z`);
  if (lastClose) return at > timeOf(lastClose);
  return true;
}

export function classifyRetweet(
  pos: EvidenceSubject,
  tweets: readonly CleanupTweet[],
  opts?: { lastClose?: string | null },
): RetweetDecision {
  const aliases = evidenceAliases(pos.ticker, pos.aliases);
  const mentioning = tweets.filter((tweet) => {
    if (tweet.source_id !== pos.source_id) return false;
    if (pos.entry_tweet_id && tweet.twitter_id === pos.entry_tweet_id) return true;
    return mentionsAsset(tweet, pos.ticker, aliases);
  });
  const retweets = mentioning.filter((tweet) => isPureRetweet(tweet));
  const rtNotes = evidenceTexts(pos).filter((item) => item.startsWith('RT @'));
  const directional = mentioning.filter((tweet) => sameDirectionOwn(tweet, pos.ticker, aliases, pos.stance));
  const inRun = directional.filter((tweet) => inCurrentOpenRun(tweet.posted_at, pos.since, opts?.lastClose ?? null));
  const anchored = anchoredToRetweet(pos, mentioning);
  const retweetEvidence = retweets.length > 0 || rtNotes.length > 0;

  if (inRun.length > 0 && anchored) {
    const earliest = inRun.reduce((best, cur) => (timeOf(cur.posted_at) < timeOf(best.posted_at) ? cur : best));
    if (!Number.isFinite(timeOf(earliest.posted_at))) return { kind: 'keep' };
    const entryAt = new Date(timeOf(earliest.posted_at)).toISOString();
    if (pos.entry_tweet_id === earliest.twitter_id && pos.entry_at && sameInstant(pos.entry_at, entryAt)) {
      return { kind: 'keep' };
    }
    return {
      kind: 'reanchor',
      entry_at: entryAt,
      entry_tweet_id: earliest.twitter_id,
      reason: `entry was anchored to a retweet; moved to ${earliest.twitter_id} inside the current open run`,
    };
  }
  if (inRun.length > 0) return { kind: 'keep' };
  if (directional.length > 0 && anchored) {
    return {
      kind: 'leave',
      reason: 'retweet anchor, but no same-direction own mention after this stance opened; left unchanged',
    };
  }
  if (!retweetEvidence) return { kind: 'keep' };
  const ids = retweets.slice(0, 3).map((tweet) => tweet.twitter_id).join(', ');
  const via = ids ? `retweet ${ids}` : 'evidence text starting RT @';
  return { kind: 'drop', reason: `no same-direction own mention in the current open run; only supporting evidence is a ${via}` };
}

function isPreListing(ticker: string, when: string | null): boolean {
  const symbol = canonicalTicker(ticker);
  if (!Object.prototype.hasOwnProperty.call(LISTING_DATES, symbol)) return false;
  return isUnpricedCall(ticker, when);
}

function alreadyUnscored(row: ClosedCall): boolean {
  return row.outcome === 'unscored'
    && num(row.entry_price) == null
    && num(row.exit_price) == null
    && num(row.return_pct) == null
    && num(row.alpha_pct) == null
    && num(row.benchmark_return_pct) == null
    && num(row.pre_move_pct) == null
    && num(row.pre_move_z) == null
    && (row.is_reaction == null);
}

function fromRaw(row: RawPosition, inTable: boolean, profileValue: Record<string, unknown> | null): Norm | null {
  const ticker = row.ticker?.trim();
  const stance = text(row.stance);
  if (!row.source_id || !ticker || !stance || isMetaProfileKey(ticker)) return null;
  return {
    source_id: row.source_id,
    ticker,
    stance,
    since: text(row.since),
    last_mentioned: text(row.last_mentioned),
    mentions: num(row.mentions) ?? 0,
    conviction: num(row.conviction),
    conviction_mentions: num(row.conviction_mentions),
    note: text(row.note),
    entry_price: num(row.entry_price),
    entry_at: text(row.entry_at),
    entry_tweet_id: text(row.entry_tweet_id),
    target_price: num(row.target_price),
    aliases: aliasesOf(row.aliases),
    asset_class: text(row.asset_class),
    updated_at: text(row.updated_at),
    created_at: text(row.created_at),
    mark_price: num(row.mark_price),
    mark_return_pct: num(row.mark_return_pct),
    benchmark_return_pct: num(row.benchmark_return_pct),
    mark_alpha_pct: num(row.mark_alpha_pct),
    pre_move_pct: num(row.pre_move_pct),
    pre_move_z: num(row.pre_move_z),
    is_reaction: row.is_reaction == null ? null : Boolean(row.is_reaction),
    marked_at: text(row.marked_at),
    evidence: row.evidence ?? null,
    in_table: inTable,
    in_profile: profileValue != null,
    profileValue,
  };
}

function fillNulls(target: Norm, obj: Record<string, unknown>): void {
  if (target.since == null) target.since = text(obj.since);
  if (target.last_mentioned == null) target.last_mentioned = text(obj.last_mentioned);
  if (target.note == null) target.note = text(obj.note);
  if (target.entry_at == null) target.entry_at = text(obj.entry_at);
  if (target.entry_tweet_id == null) target.entry_tweet_id = text(obj.entry_tweet_id);
  if (target.entry_price == null) target.entry_price = num(obj.entry_price);
  if (target.target_price == null) target.target_price = num(obj.target_price);
  if (target.conviction == null) target.conviction = num(obj.conviction);
  if (target.asset_class == null) target.asset_class = text(obj.asset_class);
  if (target.mark_price == null) target.mark_price = num(obj.mark_price);
  if (target.mark_return_pct == null) target.mark_return_pct = num(obj.mark_return_pct);
  if (target.benchmark_return_pct == null) target.benchmark_return_pct = num(obj.benchmark_return_pct);
  if (target.mark_alpha_pct == null) target.mark_alpha_pct = num(obj.mark_alpha_pct);
  if (target.pre_move_pct == null) target.pre_move_pct = num(obj.pre_move_pct);
  if (target.pre_move_z == null) target.pre_move_z = num(obj.pre_move_z);
  if (target.marked_at == null) target.marked_at = text(obj.marked_at);
  if (target.is_reaction == null && (obj.is_reaction === true || obj.is_reaction === false)) {
    target.is_reaction = obj.is_reaction;
  }
  if (!target.aliases.length) target.aliases = aliasesOf(obj.aliases);
  if (target.evidence == null && obj.evidence != null) target.evidence = obj.evidence;
  if (target.updated_at == null) target.updated_at = text(obj.updated_at);
  if (target.created_at == null) target.created_at = text(obj.created_at);
  target.in_profile = true;
  target.profileValue = obj;
}

function unify(tableRows: RawPosition[], profiles: ProfilePositions[]): Norm[] {
  const byKey = new Map<string, Norm>();
  for (const row of tableRows) {
    const norm = fromRaw(row, true, null);
    if (!norm) continue;
    byKey.set(rowKey(norm.source_id, norm.ticker), norm);
  }
  for (const profile of profiles) {
    const positions = profile.positions;
    if (!positions || typeof positions !== 'object') continue;
    for (const [ticker, value] of Object.entries(positions)) {
      if (isMetaProfileKey(ticker)) continue;
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      const obj = value as Record<string, unknown>;
      const existing = byKey.get(rowKey(profile.source_id, ticker.trim()));
      if (existing) {
        fillNulls(existing, obj);
        continue;
      }
      const norm = fromRaw({
        source_id: profile.source_id,
        ticker,
        stance: text(obj.stance),
        since: text(obj.since),
        last_mentioned: text(obj.last_mentioned),
        mentions: num(obj.mentions),
        conviction: num(obj.conviction),
        conviction_mentions: num(obj.conviction_mentions),
        note: text(obj.note),
        entry_price: num(obj.entry_price),
        entry_at: text(obj.entry_at),
        entry_tweet_id: text(obj.entry_tweet_id),
        target_price: num(obj.target_price),
        aliases: obj.aliases,
        asset_class: text(obj.asset_class),
        updated_at: text(obj.updated_at),
        created_at: text(obj.created_at),
        mark_price: num(obj.mark_price),
        mark_return_pct: num(obj.mark_return_pct),
        benchmark_return_pct: num(obj.benchmark_return_pct),
        mark_alpha_pct: num(obj.mark_alpha_pct),
        pre_move_pct: num(obj.pre_move_pct),
        pre_move_z: num(obj.pre_move_z),
        is_reaction: obj.is_reaction === true ? true : obj.is_reaction === false ? false : null,
        marked_at: text(obj.marked_at),
        evidence: obj.evidence,
      }, false, obj);
      if (norm) byKey.set(rowKey(norm.source_id, norm.ticker), norm);
    }
  }
  return [...byKey.values()];
}

function sameColumns(a: Norm, b: Norm): boolean {
  return a.stance === b.stance
    && a.since === b.since
    && a.last_mentioned === b.last_mentioned
    && a.mentions === b.mentions
    && a.conviction === b.conviction
    && a.conviction_mentions === b.conviction_mentions
    && a.note === b.note
    && a.entry_price === b.entry_price
    && a.entry_at === b.entry_at
    && a.entry_tweet_id === b.entry_tweet_id
    && a.target_price === b.target_price
    && a.asset_class === b.asset_class
    && a.mark_price === b.mark_price
    && a.mark_return_pct === b.mark_return_pct
    && a.benchmark_return_pct === b.benchmark_return_pct
    && a.mark_alpha_pct === b.mark_alpha_pct
    && a.pre_move_pct === b.pre_move_pct
    && a.pre_move_z === b.pre_move_z
    && a.is_reaction === b.is_reaction
    && a.marked_at === b.marked_at
    && JSON.stringify(a.aliases) === JSON.stringify(b.aliases);
}

function toWrite(pos: Norm): PositionWrite {
  return {
    source_id: pos.source_id,
    ticker: pos.ticker,
    stance: pos.stance,
    since: dayOf(pos.since),
    last_mentioned: dayOf(pos.last_mentioned),
    mentions: pos.mentions,
    conviction: pos.conviction,
    conviction_mentions: pos.conviction_mentions,
    note: pos.note,
    entry_price: pos.entry_price,
    entry_at: pos.entry_at,
    entry_tweet_id: pos.entry_tweet_id,
    target_price: pos.target_price,
    aliases: pos.aliases.length ? pos.aliases : null,
    asset_class: pos.asset_class,
    created_at: pos.created_at,
    mark_price: pos.mark_price,
    mark_return_pct: pos.mark_return_pct,
    benchmark_return_pct: pos.benchmark_return_pct,
    mark_alpha_pct: pos.mark_alpha_pct,
    pre_move_pct: pos.pre_move_pct,
    pre_move_z: pos.pre_move_z,
    is_reaction: pos.is_reaction,
    marked_at: pos.marked_at,
  };
}

function deletePriceKeys(value: Record<string, unknown>): void {
  for (const field of [...PRICE_FIELDS, 'is_reaction', 'marked_at'] as const) delete value[field];
}

function unionNotes(winner: Norm, rows: Norm[]): string | null {
  const ordered = [winner, ...rows.filter((row) => row.ticker !== winner.ticker).sort((a, b) => a.ticker.localeCompare(b.ticker))];
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const row of ordered) {
    const note = row.note?.trim();
    if (!note || seen.has(note)) continue;
    seen.add(note);
    parts.push(note);
  }
  if (!parts.length) return null;
  const joined = parts.join('\n');
  return joined.length > 8000 ? `${joined.slice(0, 7999)}…` : joined;
}

function unionAliases(rows: Norm[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    for (const alias of row.aliases) {
      const key = alias.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(alias);
    }
  }
  return out;
}

function unionEvidence(rows: Norm[]): unknown {
  if (!rows.some((row) => row.evidence != null)) return null;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const row of rows) {
    for (const item of evidenceTexts({ note: null, evidence: row.evidence })) {
      if (seen.has(item)) continue;
      seen.add(item);
      out.push(item);
    }
  }
  return out.length ? out : null;
}

function pickDay(rows: Norm[], field: 'since' | 'last_mentioned', earliest: boolean): string | null {
  let best: string | null = null;
  let bestTime = earliest ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
  for (const row of rows) {
    const raw = row[field];
    const day = dayOf(raw);
    if (!day || !raw) continue;
    const parsed = Date.parse(raw);
    const time = Number.isNaN(parsed) ? Date.parse(`${day}T00:00:00Z`) : parsed;
    if (earliest ? time < bestTime : time > bestTime) {
      bestTime = time;
      best = day;
    }
  }
  return best;
}

function mergeGroup(rows: Norm[]): Norm {
  const ordered = [...rows].sort((a, b) => a.ticker.localeCompare(b.ticker));
  const winner = ordered.reduce((best, cur) => (prefersThemeRow(cur, best) ? cur : best));
  const canonical = displayTicker(rows.map((row) => ({
    spelling: row.ticker,
    count: 1,
    asset_class: row.asset_class,
    entry_price: row.entry_price,
  })), winner.ticker) || winner.ticker;
  const baseProfile = winner.profileValue
    ?? rows.find((row) => row.profileValue)?.profileValue
    ?? null;
  return {
    ...winner,
    ticker: canonical,
    since: pickDay(rows, 'since', true),
    last_mentioned: pickDay(rows, 'last_mentioned', false),
    note: unionNotes(winner, rows),
    aliases: unionAliases([winner, ...rows]),
    mentions: Math.max(...rows.map((row) => row.mentions)),
    evidence: unionEvidence(rows),
    in_table: rows.some((row) => row.in_table),
    in_profile: rows.some((row) => row.in_profile),
    profileValue: baseProfile,
  };
}

function dedupeKeys(keys: Key[]): Key[] {
  const seen = new Set<string>();
  const out: Key[] = [];
  for (const key of keys) {
    const id = rowKey(key.source_id, key.ticker);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(key);
  }
  return out;
}

function dedupeIds(ids: string[]): string[] {
  return [...new Set(ids)];
}

/** Latest close/flip that ended a previous run of this stance. Closes after `since` are not that boundary. */
function lastPriorClose(pos: Norm, outcomes: readonly ClosedCall[]): string | null {
  const since = dayOf(pos.since);
  let best: string | null = null;
  for (const outcome of outcomes) {
    if (outcome.source_id !== pos.source_id) continue;
    if (outcome.ticker.trim().toLowerCase() !== pos.ticker.toLowerCase()) continue;
    const exit = outcome.exit_date;
    if (!exit) continue;
    const exitDay = dayOf(exit);
    if (since && exitDay && exitDay > since) continue;
    if (!best || timeOf(exit) > timeOf(best)) best = exit;
  }
  return best;
}

export function parseCleanupArgs(argv: readonly string[]): { apply: boolean } {
  return { apply: argv.includes('--apply') };
}

export function planStaleCleanup(input: CleanupInput): CleanupPlan {
  const originals = unify(input.tableRows, input.profiles);
  const originalByKey = new Map(originals.map((pos) => [rowKey(pos.source_id, pos.ticker), pos]));
  const tweetsBySource = new Map<string, CleanupTweet[]>();
  for (const tweet of input.tweets) {
    const list = tweetsBySource.get(tweet.source_id) ?? [];
    list.push(tweet);
    tweetsBySource.set(tweet.source_id, list);
  }

  const profiles = new Map<string, { positions: Record<string, unknown>; steps: Set<CleanupStep>; last_updated: string | null }>();
  for (const profile of input.profiles) {
    const positions: Record<string, unknown> = {};
    for (const [ticker, value] of Object.entries(profile.positions ?? {})) {
      const trimmed = ticker.trim();
      if (!trimmed) continue;
      // Keep `_supports`, `_supports_at`, and any other `_` key verbatim.
      // `_supports` is an array and `_supports_at` is a timestamp, so the
      // position-object check below would otherwise drop them on rewrite.
      if (isMetaProfileKey(trimmed)) {
        positions[trimmed] = structuredClone(value);
        continue;
      }
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      positions[trimmed] = structuredClone(value);
    }
    profiles.set(profile.source_id, { positions, steps: new Set(), last_updated: profile.last_updated ?? null });
  }

  const working = new Map<string, Norm>();
  for (const pos of originals) working.set(rowKey(pos.source_id, pos.ticker), { ...pos, aliases: [...pos.aliases] });

  const retweetKeys = new Set<string>();
  const prelistingKeys = new Set<string>();
  const themeMemberKeys = new Set<string>();
  const retweetDrops: CleanupPlan['retweetDrops'] = [];
  const retweetReanchors: CleanupPlan['retweetReanchors'] = [];
  const reanchorSkipped: CleanupPlan['reanchorSkipped'] = [];
  const needsReview: CleanupPlan['needsReview'] = [];
  const prelistingOpens: CleanupPlan['prelistingOpens'] = [];
  const themeMerges: CleanupPlan['themeMerges'] = [];

  const markProfile = (sourceId: string, step: CleanupStep) => {
    profiles.get(sourceId)?.steps.add(step);
  };
  const liveProfileObject = (pos: Norm): Record<string, unknown> => {
    const live = profiles.get(pos.source_id)?.positions[pos.ticker];
    if (live && typeof live === 'object' && !Array.isArray(live)) return structuredClone(live) as Record<string, unknown>;
    return pos.profileValue ? structuredClone(pos.profileValue) : {};
  };

  for (const pos of [...working.values()]) {
    const decision = classifyRetweet(pos, tweetsBySource.get(pos.source_id) ?? [], {
      lastClose: lastPriorClose(pos, input.outcomes),
    });
    if (decision.kind === 'keep') continue;
    const id = rowKey(pos.source_id, pos.ticker);
    if (decision.kind === 'leave') {
      reanchorSkipped.push({
        source_id: pos.source_id,
        ticker: pos.ticker,
        stance: pos.stance,
        since: pos.since,
        reason: decision.reason,
      });
      continue;
    }
    retweetKeys.add(id);
    if (decision.kind === 'drop') {
      const note = thesisNote(pos);
      if (note) {
        needsReview.push({
          source_id: pos.source_id,
          ticker: pos.ticker,
          stance: pos.stance,
          note,
          reason: decision.reason,
        });
        retweetKeys.delete(id);
        continue;
      }
      working.delete(id);
      retweetDrops.push({ source_id: pos.source_id, ticker: pos.ticker, stance: pos.stance, reason: decision.reason });
      const state = profiles.get(pos.source_id);
      if (state && pos.ticker in state.positions) {
        delete state.positions[pos.ticker];
        markProfile(pos.source_id, 'retweets');
      }
      continue;
    }
    const next = clearedPrices({ ...pos, entry_at: decision.entry_at, entry_tweet_id: decision.entry_tweet_id });
    working.set(id, next);
    retweetReanchors.push({
      source_id: pos.source_id,
      ticker: pos.ticker,
      stance: pos.stance,
      entry_at: decision.entry_at,
      entry_tweet_id: decision.entry_tweet_id,
      since: pos.since,
      reason: decision.reason,
    });
    const state = profiles.get(pos.source_id);
    if (state && pos.ticker in state.positions) {
      const patched = liveProfileObject(pos);
      patched.entry_at = decision.entry_at;
      patched.entry_tweet_id = decision.entry_tweet_id;
      deletePriceKeys(patched);
      state.positions[pos.ticker] = patched;
      markProfile(pos.source_id, 'retweets');
    }
  }

  for (const pos of [...working.values()]) {
    const when = pos.since || pos.entry_at;
    if (!isPreListing(pos.ticker, when) || !hasStoredPrice(pos)) continue;
    const id = rowKey(pos.source_id, pos.ticker);
    prelistingKeys.add(id);
    const next = clearedPrices(pos);
    working.set(id, next);
    const listed = LISTING_DATES[canonicalTicker(pos.ticker)];
    prelistingOpens.push({
      source_id: pos.source_id,
      ticker: pos.ticker,
      stance: pos.stance,
      since: pos.since,
      reason: `since ${pos.since ?? pos.entry_at} is before the ${canonicalTicker(pos.ticker)} listing ${listed}`,
    });
    const state = profiles.get(pos.source_id);
    if (state && pos.ticker in state.positions) {
      const patched = liveProfileObject(next);
      deletePriceKeys(patched);
      state.positions[pos.ticker] = patched;
      markProfile(pos.source_id, 'prelisting');
    }
  }

  const groups = new Map<string, Norm[]>();
  for (const pos of working.values()) {
    const bucket = `${pos.source_id}\0${comparisonKey(pos.ticker, pos.asset_class)}`;
    const list = groups.get(bucket) ?? [];
    list.push(pos);
    groups.set(bucket, list);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const merged = mergeGroup(group);
    const dropped = group.map((row) => row.ticker).filter((ticker) => ticker !== merged.ticker);
    for (const row of group) {
      const id = rowKey(row.source_id, row.ticker);
      themeMemberKeys.add(id);
      working.delete(id);
    }
    working.set(rowKey(merged.source_id, merged.ticker), merged);
    themeMerges.push({
      source_id: merged.source_id,
      canonical: merged.ticker,
      dropped,
      stance: merged.stance,
      since: merged.since,
      last_mentioned: merged.last_mentioned,
      reason: `${group.map((row) => row.ticker).sort((a, b) => a.localeCompare(b)).join(' + ')} → ${merged.ticker}`,
    });
    const state = profiles.get(merged.source_id);
    if (state && group.some((row) => row.ticker in state.positions)) {
      for (const row of group) {
        if (row.ticker !== merged.ticker && row.ticker in state.positions) delete state.positions[row.ticker];
      }
      const base = merged.profileValue ? structuredClone(merged.profileValue) : {};
      base.stance = merged.stance;
      if (merged.since) base.since = dayOf(merged.since); else delete base.since;
      if (merged.last_mentioned) base.last_mentioned = dayOf(merged.last_mentioned); else delete base.last_mentioned;
      if (merged.note) base.note = merged.note; else delete base.note;
      if (merged.aliases.length) base.aliases = merged.aliases; else delete base.aliases;
      base.mentions = merged.mentions;
      if (merged.conviction != null) base.conviction = merged.conviction; else delete base.conviction;
      if (merged.asset_class) base.asset_class = merged.asset_class; else delete base.asset_class;
      if (merged.entry_at) base.entry_at = merged.entry_at; else delete base.entry_at;
      if (merged.entry_tweet_id) base.entry_tweet_id = merged.entry_tweet_id; else delete base.entry_tweet_id;
      if (merged.entry_price != null) base.entry_price = merged.entry_price; else delete base.entry_price;
      if (merged.target_price != null) base.target_price = merged.target_price; else delete base.target_price;
      for (const field of PRICE_FIELDS) {
        if (field === 'entry_price') continue;
        if (merged[field] != null) base[field] = merged[field];
        else delete base[field];
      }
      if (merged.is_reaction != null) base.is_reaction = merged.is_reaction; else delete base.is_reaction;
      if (merged.marked_at) base.marked_at = merged.marked_at; else delete base.marked_at;
      if (merged.evidence != null) base.evidence = merged.evidence; else delete base.evidence;
      state.positions[merged.ticker] = base;
      markProfile(merged.source_id, 'themes');
    }
  }

  const prelistingClosed: CleanupPlan['prelistingClosed'] = [];
  for (const outcome of input.outcomes) {
    if (!isPreListing(outcome.ticker, outcome.entry_date ?? null) || alreadyUnscored(outcome)) continue;
    const symbol = canonicalTicker(outcome.ticker);
    prelistingClosed.push({
      id: outcome.id,
      source_id: outcome.source_id,
      ticker: outcome.ticker,
      outcome: outcome.outcome ?? null,
      entry_date: outcome.entry_date ?? null,
      reason: `entry ${outcome.entry_date} is before the ${symbol} listing ${LISTING_DATES[symbol]}`,
    });
  }
  const unscoreIds = new Set(prelistingClosed.map((row) => row.id));

  const closedLogs: CleanupPlan['closedLogs'] = [];
  const aliasesByKey = new Map(originals.map((pos) => [rowKey(pos.source_id, pos.ticker), pos.aliases]));
  for (const outcome of input.outcomes) {
    if (unscoreIds.has(outcome.id)) continue;
    const aliases = aliasesByKey.get(rowKey(outcome.source_id, outcome.ticker)) ?? [];
    const decision = classifyRetweet({
      source_id: outcome.source_id,
      ticker: outcome.ticker,
      stance: outcome.stance,
      since: dayOf(outcome.entry_date),
      entry_at: null,
      entry_tweet_id: null,
      note: null,
      aliases,
      evidence: null,
      entry_price: num(outcome.entry_price),
      mark_price: null,
      mark_return_pct: null,
      benchmark_return_pct: null,
      mark_alpha_pct: null,
      pre_move_pct: null,
      pre_move_z: null,
    }, tweetsBySource.get(outcome.source_id) ?? []);
    if (decision.kind !== 'drop') continue;
    closedLogs.push({
      id: outcome.id,
      source_id: outcome.source_id,
      ticker: outcome.ticker,
      outcome: outcome.outcome ?? null,
      reason: `${decision.reason}; closed outcome left unchanged`,
    });
  }

  const deletePositions: CleanupPlan['deletePositions'] = [];
  const upsertPositions: CleanupPlan['upsertPositions'] = [];
  const backup: CleanupPlan['backup'] = {
    retweets: blankBackup(),
    prelisting: blankBackup(),
    themes: blankBackup(),
  };

  const stepsFor = (id: string): CleanupStep[] => {
    const steps: CleanupStep[] = [];
    if (retweetKeys.has(id)) steps.push('retweets');
    if (prelistingKeys.has(id)) steps.push('prelisting');
    if (themeMemberKeys.has(id)) steps.push('themes');
    return steps;
  };
  const lastStep = (id: string, fallback: CleanupStep): CleanupStep => {
    const steps = stepsFor(id);
    return steps.length ? steps[steps.length - 1] : fallback;
  };

  for (const original of originals) {
    if (!original.in_table) continue;
    const id = rowKey(original.source_id, original.ticker);
    const steps = stepsFor(id);
    if (!steps.length) continue;
    for (const step of steps) backup[step].positions.push({ source_id: original.source_id, ticker: original.ticker });
    if (!working.has(id)) {
      deletePositions.push({ source_id: original.source_id, ticker: original.ticker, step: lastStep(id, 'retweets') });
    }
  }

  for (const final of working.values()) {
    const id = rowKey(final.source_id, final.ticker);
    const original = originalByKey.get(id);
    if (!final.in_table) continue;
    if (original?.in_table && sameColumns(final, original)) continue;
    const step = original ? lastStep(id, 'themes') : 'themes';
    upsertPositions.push({ ...toWrite(final), step });
    backup[step].written.push({ source_id: final.source_id, ticker: final.ticker });
    if (original?.in_table && !backup[step].positions.some((key) => rowKey(key.source_id, key.ticker) === id)) {
      backup[step].positions.push({ source_id: final.source_id, ticker: final.ticker });
    }
  }

  const profileWrites: CleanupPlan['profileWrites'] = [];
  for (const [sourceId, state] of profiles) {
    if (state.steps.size === 0) continue;
    profileWrites.push({ source_id: sourceId, positions: state.positions, last_updated: state.last_updated });
    for (const step of state.steps) backup[step].profiles.push(sourceId);
  }

  for (const row of prelistingClosed) backup.prelisting.outcomes.push(row.id);

  for (const step of Object.keys(backup) as CleanupStep[]) {
    backup[step].positions = dedupeKeys(backup[step].positions);
    backup[step].written = dedupeKeys(backup[step].written);
    backup[step].profiles = dedupeIds(backup[step].profiles);
    backup[step].outcomes = dedupeIds(backup[step].outcomes);
  }

  const byName = <T extends { source_id: string; ticker: string }>(rows: T[]) => rows.sort((a, b) => a.source_id.localeCompare(b.source_id) || a.ticker.localeCompare(b.ticker));

  return {
    retweetDrops: byName(retweetDrops),
    retweetReanchors: byName(retweetReanchors),
    reanchorSkipped: byName(reanchorSkipped),
    needsReview: byName(needsReview),
    closedLogs: closedLogs.sort((a, b) => a.source_id.localeCompare(b.source_id) || a.ticker.localeCompare(b.ticker) || a.id.localeCompare(b.id)),
    prelistingOpens: byName(prelistingOpens),
    prelistingClosed: prelistingClosed.sort((a, b) => a.ticker.localeCompare(b.ticker) || a.id.localeCompare(b.id)),
    themeMerges: themeMerges.sort((a, b) => a.source_id.localeCompare(b.source_id) || a.canonical.localeCompare(b.canonical)),
    deletePositions: deletePositions.sort((a, b) => a.source_id.localeCompare(b.source_id) || a.ticker.localeCompare(b.ticker)),
    upsertPositions: upsertPositions.sort((a, b) => a.source_id.localeCompare(b.source_id) || a.ticker.localeCompare(b.ticker)),
    outcomeUnscores: [...unscoreIds].sort(),
    profileWrites: profileWrites.sort((a, b) => a.source_id.localeCompare(b.source_id)),
    backup,
    summary: {
      retweets_removed: retweetDrops.length,
      retweets_reanchored: retweetReanchors.length,
      reanchor_skipped: reanchorSkipped.length,
      needs_review: needsReview.length,
      retweet_closed_logged: closedLogs.length,
      prelisting_open_unpriced: prelistingOpens.length,
      prelisting_closed_unscored: prelistingClosed.length,
      theme_groups: themeMerges.length,
      theme_rows_removed: themeMerges.reduce((sum, row) => sum + row.dropped.length, 0),
      theme_rows_written: upsertPositions.filter((row) => row.step === 'themes').length,
      profiles_written: profileWrites.length,
    },
  };
}

function who(handles: Map<string, string> | undefined, sourceId: string): string {
  const handle = handles?.get(sourceId);
  return handle ? `@${handle}` : sourceId;
}

function sampleLines(lines: string[]): string[] {
  if (lines.length <= SAMPLE_LIMIT) return lines;
  return [...lines.slice(0, SAMPLE_LIMIT), `  … ${lines.length - SAMPLE_LIMIT} more`];
}

export function formatCleanupReport(
  plan: CleanupPlan,
  opts?: { apply?: boolean; handles?: Map<string, string> },
): string {
  const handles = opts?.handles;
  const { summary } = plan;
  const lines = [
    opts?.apply ? 'stale position cleanup (apply)' : 'stale position cleanup (dry-run)',
    'retweets',
    `  removed: ${summary.retweets_removed}`,
    `  reanchored: ${summary.retweets_reanchored}`,
    `  reanchor left unchanged: ${summary.reanchor_skipped}`,
    `  needs review: ${summary.needs_review}`,
    `  closed outcomes logged (not modified): ${summary.retweet_closed_logged}`,
    '  samples:',
    ...sampleLines([
      ...plan.retweetDrops.map((row) => `  ${who(handles, row.source_id)} ${row.ticker} ${row.stance} — ${row.reason}`),
      ...plan.retweetReanchors.map((row) => `  ${who(handles, row.source_id)} ${row.ticker} ${row.stance} — ${row.reason}`),
      ...plan.reanchorSkipped.map((row) => `  ${who(handles, row.source_id)} ${row.ticker} ${row.stance} since=${row.since ?? 'null'} — ${row.reason}`),
      ...plan.closedLogs.map((row) => `  ${who(handles, row.source_id)} ${row.ticker} outcome=${row.outcome ?? 'null'} — ${row.reason}`),
    ]),
    'needs review',
    `  count: ${summary.needs_review}`,
    '  samples:',
    ...sampleLines(plan.needsReview.map((row) => `  ${who(handles, row.source_id)} ${row.ticker} ${row.stance} — ${row.reason}; note: ${row.note.replace(/\s+/g, ' ').slice(0, 180)}`)),
    'prelisting',
    `  open prices cleared: ${summary.prelisting_open_unpriced}`,
    `  closed calls unscored: ${summary.prelisting_closed_unscored}`,
    '  samples:',
    ...sampleLines([
      ...plan.prelistingOpens.map((row) => `  ${who(handles, row.source_id)} ${row.ticker} ${row.stance} — ${row.reason}`),
      ...plan.prelistingClosed.map((row) => `  ${who(handles, row.source_id)} ${row.ticker} outcome=${row.outcome ?? 'null'} — ${row.reason}`),
    ]),
    'themes',
    `  groups: ${summary.theme_groups}`,
    `  duplicate rows removed: ${summary.theme_rows_removed}`,
    `  canonical rows written: ${summary.theme_rows_written}`,
    '  samples:',
    ...sampleLines(plan.themeMerges.map((row) => `  ${who(handles, row.source_id)} ${row.reason}; stance=${row.stance} since=${row.since ?? 'null'} last_mentioned=${row.last_mentioned ?? 'null'}`)),
    `profiles rewritten: ${summary.profiles_written}`,
    'rows changed',
    `  retweets: removed=${summary.retweets_removed} reanchored=${summary.retweets_reanchored} left_unchanged=${summary.reanchor_skipped} needs_review=${summary.needs_review}`,
    `  prelisting: open=${summary.prelisting_open_unpriced} closed=${summary.prelisting_closed_unscored}`,
    `  themes: groups=${summary.theme_groups} removed=${summary.theme_rows_removed} written=${summary.theme_rows_written}`,
  ];
  return lines.join('\n');
}

function dollarQuote(body: string): string {
  let tag = 'junto_cleanup';
  while (body.includes(`$${tag}$`)) tag += '_x';
  return `$${tag}$${body}$${tag}$`;
}

function backupTableSql(name: string): string {
  return `
  create table if not exists ${name} (
    backup_id bigint generated always as identity primary key,
    backed_up_at timestamptz not null default now(),
    relation text not null,
    source_id uuid,
    ticker text,
    row_data jsonb not null
  );
  alter table ${name} enable row level security;
  revoke all on table ${name} from public, anon, authenticated;`;
}

export function planHasWrites(plan: CleanupPlan): boolean {
  return plan.deletePositions.length > 0
    || plan.upsertPositions.length > 0
    || plan.outcomeUnscores.length > 0
    || plan.profileWrites.length > 0;
}

/**
 * One DO block. exec_sql runs it as a single statement, so the backup inserts
 * and the edits commit or roll back together. Returns null when there is
 * nothing to write.
 */
export function buildCleanupSql(plan: CleanupPlan): string | null {
  if (!planHasWrites(plan)) return null;
  const payload = {
    deletePositions: plan.deletePositions.map(({ source_id, ticker }) => ({ source_id, ticker })),
    upsertPositions: plan.upsertPositions.map(({ step, ...row }) => {
      if (step !== 'retweets' && step !== 'prelisting' && step !== 'themes') {
        throw new Error(`unknown cleanup step ${String(step)}`);
      }
      return row;
    }),
    outcomeUnscores: plan.outcomeUnscores.map((id) => ({ id })),
    profileWrites: plan.profileWrites,
    backup: plan.backup,
  };
  const planLiteral = dollarQuote(JSON.stringify(payload));
  const tables = CLEANUP_BACKUP_TABLES;
  const inner = `
declare
  plan jsonb := ${planLiteral};
begin
  set local statement_timeout = '120s';
  lock table source_positions, source_analyst_profiles, source_call_outcomes in share row exclusive mode;
  ${backupTableSql(tables.retweets)}
  ${backupTableSql(tables.prelisting)}
  ${backupTableSql(tables.themes)}

  insert into ${tables.retweets} (relation, source_id, ticker, row_data)
  select 'source_positions', sp.source_id, sp.ticker, to_jsonb(sp)
  from source_positions sp
  join jsonb_to_recordset(coalesce(plan #> '{backup,retweets,positions}', '[]'::jsonb)) as d(source_id uuid, ticker text)
    on sp.source_id = d.source_id and sp.ticker = d.ticker;
  insert into ${tables.retweets} (relation, source_id, ticker, row_data)
  select 'source_analyst_profiles', p.source_id, null, jsonb_build_object('positions', p.positions)
  from source_analyst_profiles p
  join jsonb_array_elements_text(coalesce(plan #> '{backup,retweets,profiles}', '[]'::jsonb)) as s(source_id)
    on p.source_id = s.source_id::uuid;
  insert into ${tables.retweets} (relation, source_id, ticker, row_data)
  select 'written_source_positions', d.source_id, d.ticker, jsonb_build_object('source_id', d.source_id, 'ticker', d.ticker)
  from jsonb_to_recordset(coalesce(plan #> '{backup,retweets,written}', '[]'::jsonb)) as d(source_id uuid, ticker text);

  insert into ${tables.prelisting} (relation, source_id, ticker, row_data)
  select 'source_positions', sp.source_id, sp.ticker, to_jsonb(sp)
  from source_positions sp
  join jsonb_to_recordset(coalesce(plan #> '{backup,prelisting,positions}', '[]'::jsonb)) as d(source_id uuid, ticker text)
    on sp.source_id = d.source_id and sp.ticker = d.ticker;
  insert into ${tables.prelisting} (relation, source_id, ticker, row_data)
  select 'source_analyst_profiles', p.source_id, null, jsonb_build_object('positions', p.positions)
  from source_analyst_profiles p
  join jsonb_array_elements_text(coalesce(plan #> '{backup,prelisting,profiles}', '[]'::jsonb)) as s(source_id)
    on p.source_id = s.source_id::uuid;
  insert into ${tables.prelisting} (relation, source_id, ticker, row_data)
  select 'source_call_outcomes', o.source_id, o.ticker, to_jsonb(o)
  from source_call_outcomes o
  join jsonb_array_elements_text(coalesce(plan #> '{backup,prelisting,outcomes}', '[]'::jsonb)) as s(id)
    on o.id = s.id::uuid;
  insert into ${tables.prelisting} (relation, source_id, ticker, row_data)
  select 'written_source_positions', d.source_id, d.ticker, jsonb_build_object('source_id', d.source_id, 'ticker', d.ticker)
  from jsonb_to_recordset(coalesce(plan #> '{backup,prelisting,written}', '[]'::jsonb)) as d(source_id uuid, ticker text);

  insert into ${tables.themes} (relation, source_id, ticker, row_data)
  select 'source_positions', sp.source_id, sp.ticker, to_jsonb(sp)
  from source_positions sp
  join jsonb_to_recordset(coalesce(plan #> '{backup,themes,positions}', '[]'::jsonb)) as d(source_id uuid, ticker text)
    on sp.source_id = d.source_id and sp.ticker = d.ticker;
  insert into ${tables.themes} (relation, source_id, ticker, row_data)
  select 'source_analyst_profiles', p.source_id, null, jsonb_build_object('positions', p.positions)
  from source_analyst_profiles p
  join jsonb_array_elements_text(coalesce(plan #> '{backup,themes,profiles}', '[]'::jsonb)) as s(source_id)
    on p.source_id = s.source_id::uuid;
  insert into ${tables.themes} (relation, source_id, ticker, row_data)
  select 'written_source_positions', d.source_id, d.ticker, jsonb_build_object('source_id', d.source_id, 'ticker', d.ticker)
  from jsonb_to_recordset(coalesce(plan #> '{backup,themes,written}', '[]'::jsonb)) as d(source_id uuid, ticker text);

  insert into ${tables.retweets} (relation, source_id, ticker, row_data)
  select 'skipped_profile', r.source_id, null,
    jsonb_build_object('last_updated', r.last_updated, 'reason', 'profile changed since it was read')
  from jsonb_to_recordset(coalesce(plan->'profileWrites', '[]'::jsonb)) as r(source_id uuid, positions jsonb, last_updated timestamptz)
  join source_analyst_profiles p on p.source_id = r.source_id
  where p.last_updated is distinct from r.last_updated;

  delete from source_positions sp
  using jsonb_to_recordset(coalesce(plan->'deletePositions', '[]'::jsonb)) as d(source_id uuid, ticker text)
  where sp.source_id = d.source_id and sp.ticker = d.ticker
    and not exists (
      select 1
      from jsonb_to_recordset(coalesce(plan->'profileWrites', '[]'::jsonb)) as guard(source_id uuid, positions jsonb, last_updated timestamptz)
      join source_analyst_profiles guard_p on guard_p.source_id = guard.source_id
      where guard.source_id = d.source_id
        and guard_p.last_updated is distinct from guard.last_updated
    );

  insert into source_positions (
    source_id, ticker, stance, since, last_mentioned, mentions, conviction, conviction_mentions,
    note, entry_price, entry_at, entry_tweet_id, target_price, aliases, asset_class, created_at,
    mark_price, mark_return_pct, benchmark_return_pct, mark_alpha_pct, pre_move_pct, pre_move_z,
    is_reaction, marked_at, updated_at
  )
  select
    d.source_id, d.ticker, d.stance, d.since, d.last_mentioned, coalesce(d.mentions, 0), d.conviction,
    d.conviction_mentions, d.note, d.entry_price, d.entry_at, d.entry_tweet_id, d.target_price, d.aliases,
    d.asset_class, coalesce(d.created_at, now()), d.mark_price, d.mark_return_pct, d.benchmark_return_pct,
    d.mark_alpha_pct, d.pre_move_pct, d.pre_move_z, d.is_reaction, d.marked_at, now()
  from jsonb_to_recordset(coalesce(plan->'upsertPositions', '[]'::jsonb)) as d(
    source_id uuid,
    ticker text,
    stance text,
    since date,
    last_mentioned date,
    mentions int,
    conviction int,
    conviction_mentions int,
    note text,
    entry_price numeric,
    entry_at timestamptz,
    entry_tweet_id text,
    target_price numeric,
    aliases jsonb,
    asset_class text,
    created_at timestamptz,
    mark_price numeric,
    mark_return_pct numeric,
    benchmark_return_pct numeric,
    mark_alpha_pct numeric,
    pre_move_pct numeric,
    pre_move_z numeric,
    is_reaction boolean,
    marked_at timestamptz
  )
  where not exists (
    select 1
    from jsonb_to_recordset(coalesce(plan->'profileWrites', '[]'::jsonb)) as guard(source_id uuid, positions jsonb, last_updated timestamptz)
    join source_analyst_profiles guard_p on guard_p.source_id = guard.source_id
    where guard.source_id = d.source_id
      and guard_p.last_updated is distinct from guard.last_updated
  )
  on conflict (source_id, ticker) do update set
    stance = excluded.stance,
    since = excluded.since,
    last_mentioned = excluded.last_mentioned,
    mentions = excluded.mentions,
    conviction = excluded.conviction,
    conviction_mentions = excluded.conviction_mentions,
    note = excluded.note,
    entry_price = excluded.entry_price,
    entry_at = excluded.entry_at,
    entry_tweet_id = excluded.entry_tweet_id,
    target_price = excluded.target_price,
    aliases = excluded.aliases,
    asset_class = excluded.asset_class,
    mark_price = excluded.mark_price,
    mark_return_pct = excluded.mark_return_pct,
    benchmark_return_pct = excluded.benchmark_return_pct,
    mark_alpha_pct = excluded.mark_alpha_pct,
    pre_move_pct = excluded.pre_move_pct,
    pre_move_z = excluded.pre_move_z,
    is_reaction = excluded.is_reaction,
    marked_at = excluded.marked_at,
    updated_at = now();

  update source_call_outcomes o
  set outcome = 'unscored',
      return_pct = null,
      entry_price = null,
      exit_price = null,
      alpha_pct = null,
      benchmark_return_pct = null,
      pre_move_pct = null,
      pre_move_z = null,
      is_reaction = null
  from jsonb_to_recordset(coalesce(plan->'outcomeUnscores', '[]'::jsonb)) as d(id uuid)
  where o.id = d.id;

  update source_analyst_profiles p
  set positions = d.positions,
      last_updated = now()
  from jsonb_to_recordset(coalesce(plan->'profileWrites', '[]'::jsonb)) as d(source_id uuid, positions jsonb, last_updated timestamptz)
  where p.source_id = d.source_id
    and p.last_updated is not distinct from d.last_updated;
end`;
  let tag = 'junto_cleanup_do';
  while (inner.includes(`$${tag}$`)) tag += '_x';
  return `-- One transaction: backup rows, then edit. A failure rolls both back.\ndo $${tag}$${inner}\n$${tag}$;\n`;
}
