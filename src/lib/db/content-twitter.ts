import { getSupabase } from './client';
import type { ContentTwitter, GroupedTweets } from '@/types';
import { isPureRetweet, quoteFromRaw, replyFlagFromRaw } from '../twitter/tweet-flags';
import { relativeEngagement, usualEngagement, type EngagementRow } from '../twitter/engagement';

const supabase = () => getSupabase();

export async function storeTwitterContent(
  sourceId: string,
  tweets: {
    twitter_id: string;
    content: string;
    posted_at: string;
    likes?: number;
    retweets?: number;
    replies?: number;
    is_retweet?: boolean;
    is_reply?: boolean;
    thread_id?: string;
    raw_data?: Record<string, unknown>;
  }[]
): Promise<number> {
  if (tweets.length === 0) return 0;

  const rows = tweets.map((t) => ({
    source_id: sourceId,
    twitter_id: t.twitter_id,
    content: stripNul(t.content),
    posted_at: t.posted_at,
    likes: t.likes ?? 0,
    retweets: t.retweets ?? 0,
    replies: t.replies ?? 0,
    is_retweet: t.is_retweet ?? false,
    is_reply: t.is_reply ?? false,
    thread_id: t.thread_id ?? null,
    raw_data: sanitizeJson(t.raw_data ?? {}),
    fetched_at: new Date().toISOString(),
  }));

  // DB IO (Dec 28): re-pulled tweets used to rewrite the whole row incl. raw_data
  // (large jsonb) on every conflict — 443k updates on a ~1GB table, the main disk-IO
  // drain behind the Dec 12-13 and Dec 22-23 outages. Existing tweets now only
  // refresh engagement + fetched_at; Postgres keeps the untouched raw_data TOAST.
  const existing = new Set<string>();
  for (let i = 0; i < rows.length; i += 200) {
    const ids = rows.slice(i, i + 200).map((r) => r.twitter_id);
    const { data: ex, error: exErr } = await supabase().from('content_twitter').select('twitter_id').in('twitter_id', ids);
    if (exErr) { existing.clear(); break; } // fall back to full upsert — correctness over IO
    for (const r of ex || []) existing.add(String((r as any).twitter_id));
  }
  const slim = (r: (typeof rows)[number]) => {
    if (!existing.has(r.twitter_id)) return r;
    const { raw_data: _raw, is_retweet: _rt, is_reply: _rp, thread_id: _t, ...rest } = r; // content stays: NOT NULL is checked on the proposed row
    return rest;
  };
  const freshRows = rows.filter((r) => !existing.has(r.twitter_id));
  const knownRows = rows.filter((r) => existing.has(r.twitter_id)).map(slim);
  const write = (batch: any[]) => supabase().from('content_twitter').upsert(batch, { onConflict: 'twitter_id' }).select('id');

  const results = await Promise.all([freshRows, knownRows].filter((b) => b.length).map(write));
  const error = results.find((r) => r.error)?.error;
  if (!error) return results.reduce((n, r) => n + (r.data?.length ?? 0), 0);

  // Batch failed — salvage row by row so one bad tweet can't drop a handle's whole
  // pull, then surface the first error (with the count lost) to the caller.
  let stored = 0;
  let firstError: string | null = null;
  for (const row of rows) {
    const r = await write([slim(row)]);
    if (r.error) firstError ??= `${r.error.code ?? ''} ${r.error.message}`.trim();
    else stored += r.data?.length ?? 0;
  }
  if (stored === 0) throw new Error(`content_twitter upsert failed: ${error.code ?? ''} ${error.message}`.trim());
  if (firstError) console.warn(`[content_twitter] stored ${stored}/${rows.length}; first row error: ${firstError}`);
  return stored;
}

// Postgres text/jsonb reject NUL (\u0000), which scraped tweet payloads can contain.
function stripNul(s: string): string {
  return typeof s === 'string' ? s.replace(/\u0000/g, '') : s;
}

function sanitizeJson(v: Record<string, unknown>): Record<string, unknown> {
  try {
    return JSON.parse(JSON.stringify(v).replace(/\\u0000/g, ''));
  } catch {
    return {};
  }
}

// Shape consumed by updateSourceProfile (profile-updater). Kept permissive so it
// matches the objects the callers were building inline before this was centralized.
export interface ProfileSynthesisTweet {
  twitter_id: string;
  content: string;
  posted_at: string;
  likes: number;
  retweets: number;
  replies: number;
  is_retweet: boolean;
  is_reply: boolean;
  /** Derived from raw_data. content_twitter has no is_quote column. */
  is_quote_tweet: boolean;
  quoted_tweet_content: string | null;
  quote_author: string | null;
  thread_id?: string;
  raw_data?: Record<string, unknown>;
}

/**
 * Select the tweets to feed profile synthesis, RECENCY-FIRST.
 *
 * The old logic sorted by engagement (likes + 2·retweets) and took the top 30.
 * Fresh tweets haven't accumulated engagement yet, so they were systematically
 * dropped in favour of older viral tweets — which made `last_mentioned` reflect
 * old high-engagement tweets and positions read "stale" even right after a
 * re-synth. This is the fix for "actively tweeted about it but it shows stale".
 *
 * We guarantee the most recent `recent` own posts are always included, then top up
 * with the highest-engagement posts from the remaining window for signal.
 * Pure retweets are removed first so they cannot take one of those slots.
 */
function toProfileTweet(r: ContentTwitter): ProfileSynthesisTweet {
  const quote = quoteFromRaw(r.raw_data);
  return {
    twitter_id: r.twitter_id,
    content: r.content,
    posted_at: r.posted_at,
    likes: r.likes ?? 0,
    retweets: r.retweets ?? 0,
    replies: r.replies ?? 0,
    // Column plus actor payload. A retweet whose text is "RT @" or whose
    // raw_data.isRetweet is set is still a retweet when the column was missed.
    is_retweet: isPureRetweet(r),
    // Column was never written for historical rows (the actor's isReply was
    // ignored). Derive it from raw_data so extraction sees the real flag
    // without a backfill. New ingests persist is_reply directly.
    is_reply: r.is_reply === true || replyFlagFromRaw(r.raw_data),
    is_quote_tweet: quote.isQuote,
    quoted_tweet_content: quote.text,
    quote_author: quote.author,
    thread_id: r.thread_id ?? undefined,
    raw_data: r.raw_data,
  };
}

// Map the FULL set of rows (no sampling) — used for the raw-text last_mentioned
// scan, which must see every tweet in the window, not just the LLM sample.
// Retweets stay in this list; the scan skips them (is_retweet / RT @ / raw isRetweet).
// Quote text is copied off raw_data (there is no quote column).
export function mapProfileTweets(rows: ContentTwitter[]): ProfileSynthesisTweet[] {
  return rows.map(toProfileTweet);
}

export function selectProfileSynthesisTweets(
  rows: ContentTwitter[],
  opts: { recent?: number; topEngagement?: number } = {}
): ProfileSynthesisTweet[] {
  const recentCount = opts.recent ?? 25;
  const topCount = opts.topEngagement ?? 15;

  // Drop pure retweets before sampling. They are not this account's words, and
  // a viral retweet must not take a recency or engagement slot from an original post.
  const ownPosts = rows.filter((r) => !isPureRetweet(r));

  // Age-adjusted, so a post pulled minutes after it went up isn't outranked by one
  // that simply had longer to collect likes before its pull.
  const usual = usualEngagement(ownPosts);
  const eng = (r: ContentTwitter) =>
    usual == null ? (r.likes ?? 0) + (r.retweets ?? 0) * 1.5 : relativeEngagement(r, usual);

  const byRecency = [...ownPosts].sort(
    (a, b) => new Date(b.posted_at).getTime() - new Date(a.posted_at).getTime()
  );
  const mostRecent = byRecency.slice(0, recentCount);
  const topEngaged = byRecency
    .slice(recentCount)
    .sort((a, b) => eng(b) - eng(a))
    .slice(0, topCount);

  return [...mostRecent, ...topEngaged].map(toProfileTweet);
}

// Every content_twitter column except raw_data. raw_data is ~2.5KB of TOASTed jsonb
// per row: selecting it makes Postgres detoast every matching row and ships megabytes
// to a caller that only wants the tweet text and counts.
const LITE_COLUMNS =
  'id, source_id, twitter_id, content, posted_at, likes, retweets, replies, is_retweet, is_reply, thread_id, fetched_at';

export type ContentTwitterLite = Omit<ContentTwitter, 'raw_data'>;

/**
 * Recent tweets WITH raw_data. Only for callers that read the actor payload
 * (profile synthesis: quote text, reply/retweet flags). Everything else should
 * use getRecentTweetsForSources.
 */
export async function getRecentContentForSources(
  sourceIds: string[],
  hoursBack: number = 48
): Promise<ContentTwitter[]> {
  const since = new Date(Date.now() - hoursBack * 60 * 60 * 1000).toISOString();

  const { data, error } = await supabase()
    .from('content_twitter')
    .select('*')
    .in('source_id', sourceIds)
    .gte('posted_at', since)
    .order('posted_at', { ascending: false });

  if (error) throw error;
  return data || [];
}

/** Same rows and order as getRecentContentForSources, without raw_data. */
export async function getRecentTweetsForSources(
  sourceIds: string[],
  hoursBack: number = 48
): Promise<ContentTwitterLite[]> {
  const since = new Date(Date.now() - hoursBack * 60 * 60 * 1000).toISOString();

  const { data, error } = await supabase()
    .from('content_twitter')
    .select(LITE_COLUMNS)
    .in('source_id', sourceIds)
    .gte('posted_at', since)
    .order('posted_at', { ascending: false });

  if (error) throw error;
  return data || [];
}

export async function getContextContentForSources(
  sourceIds: string[],
  daysBack: number = 180,
  excludeRecentHours: number = 48
): Promise<ContentTwitterLite[]> {
  const sinceDate = new Date(Date.now() - daysBack * 24 * 60 * 60 * 1000).toISOString();
  const recentCutoff = new Date(Date.now() - excludeRecentHours * 60 * 60 * 1000).toISOString();

  const { data, error } = await supabase()
    .from('content_twitter')
    .select(LITE_COLUMNS)
    .in('source_id', sourceIds)
    .gte('posted_at', sinceDate)
    .lt('posted_at', recentCutoff)
    .order('likes', { ascending: false })
    .limit(100);

  if (error) throw error;
  return data || [];
}

const USUAL_DAYS = 14;
const USUAL_PAGE = 1000; // PostgREST caps a response at 1000 rows
const USUAL_MAX_PAGES = 5;

/**
 * Each source's usual engagement over the last two weeks, for ranking tweets against
 * their own account. Best-effort: returns null on failure and callers rank on raw counts.
 */
export async function getUsualEngagement(sourceIds: string[]): Promise<Record<string, number | null> | null> {
  if (sourceIds.length === 0) return {};
  try {
    const since = new Date(Date.now() - USUAL_DAYS * 24 * 60 * 60 * 1000).toISOString();
    const bySource: Record<string, EngagementRow[]> = {};
    for (let page = 0; page < USUAL_MAX_PAGES; page++) {
      const { data, error } = await supabase()
        .from('content_twitter')
        .select('source_id, posted_at, fetched_at, likes, retweets, is_retweet, is_reply')
        .in('source_id', sourceIds)
        .gte('posted_at', since)
        .order('posted_at', { ascending: false })
        .order('id')
        .range(page * USUAL_PAGE, (page + 1) * USUAL_PAGE - 1);
      if (error) throw error;
      for (const r of data ?? []) (bySource[r.source_id] ??= []).push(r);
      if ((data?.length ?? 0) < USUAL_PAGE) break;
    }
    return Object.fromEntries(sourceIds.map((id) => [id, usualEngagement(bySource[id] ?? [])]));
  } catch (e) {
    console.warn('[content_twitter] usual engagement unavailable, ranking on raw counts', e);
    return null;
  }
}

/**
 * Group content by source handle for the synthesis pipeline.
 * Requires a sourceMap of { source_id: handle } to group by.
 * With `usual` (getUsualEngagement), each tweet also gets a `signal` for ranking.
 */
export function groupContentByHandle(
  content: ContentTwitterLite[],
  sourceMap: Record<string, string>,
  usual?: Record<string, number | null> | null,
): GroupedTweets {
  const grouped: GroupedTweets = {};

  for (const item of content) {
    const handle = sourceMap[item.source_id];
    if (!handle) continue;

    if (!grouped[handle]) grouped[handle] = [];
    grouped[handle].push({
      twitter_id: item.twitter_id,
      content: item.content,
      likes: item.likes,
      retweets: item.retweets,
      posted_at: item.posted_at,
      thread_id: item.thread_id ?? undefined,
      ...(usual ? { signal: relativeEngagement(item, usual[item.source_id]) } : {}),
    });
  }

  return grouped;
}

export async function getContentCountForSource(sourceId: string, hoursBack: number = 48): Promise<number> {
  const since = new Date(Date.now() - hoursBack * 60 * 60 * 1000).toISOString();

  const { count, error } = await supabase()
    .from('content_twitter')
    .select('id', { count: 'exact', head: true })
    .eq('source_id', sourceId)
    .gte('posted_at', since);

  if (error) throw error;
  return count ?? 0;
}

export async function cleanupOldContent(daysToKeep: number = 90): Promise<number> {
  const cutoff = new Date(Date.now() - daysToKeep * 24 * 60 * 60 * 1000).toISOString();

  const { data, error } = await supabase()
    .from('content_twitter')
    .delete()
    .lt('posted_at', cutoff)
    .select('id');

  if (error) throw error;
  return data?.length ?? 0;
}
