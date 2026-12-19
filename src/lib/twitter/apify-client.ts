/**
 * Apify Twitter Scraper Client
 * Uses xquik/x-tweet-scraper (kaitoeasyapi's cheapest scraper was discontinued Dec 19 2026)
 * Rate: see APIFY_COST_PER_TWEET in ../costs
 */

export interface ApifyTweet {
  id: string;
  text: string;
  createdAt: string;
  likeCount: number;
  retweetCount: number;
  replyCount: number;
  author: {
    userName: string;
    name: string;
    followers?: number;
  };
  conversationId?: string;
  /** Actor field. Older payloads used inReplyToStatusId; see mapActorTweet. */
  isReply?: boolean | string;
  isRetweet?: boolean | string;
  isQuote?: boolean | string;
  inReplyToId?: string;
  inReplyToStatusId?: string;
  quoted_tweet?: { text?: string; author?: { userName?: string } };
  retweeted_tweet?: { text?: string; author?: { userName?: string } };
  quotedTweet?: { text: string };
}

export interface FetchedTweet {
  twitter_id: string;
  content: string;
  posted_at: string;
  likes: number;
  retweets: number;
  replies: number;
  is_retweet: boolean;
  is_reply: boolean;
  is_quote_tweet: boolean;
  quoted_tweet_content: string | null;
  thread_id: string | null;
  thread_position: number | null;
  raw_data: Record<string, unknown>;
}

import { recordCost, apifyCostCents } from '../costs';
import { sendAlert } from '../alerts';
import { mapActorTweet } from './tweet-flags';

// Dec 19 2026: kaitoeasyapi's "cheapest" scraper was permanently discontinued
// (runs FAILED 410 Gone). xquik's actor takes the same X search syntax
// (from:/since_time:/list:) and its legacy output mirrors the old shape, at
// ~$0.15/1k results. Result cap is maxItems on this actor.
export const APIFY_ACTOR_ID = 'xquik~x-tweet-scraper';
/** Common input for search-style runs on the tweet actor. */
export function tweetSearchInput(searchTerms: string[], maxItems: number) {
  return { searchTerms, maxItems, queryType: 'Latest', outputVariant: 'legacy' };
}
const APIFY_BASE_URL = 'https://api.apify.com/v2';

async function requireApifyToken(route: string): Promise<string> {
  const token = process.env.APIFY_API_KEY;
  if (token) return token;
  await sendAlert({
    key: 'apify:start',
    route,
    status: 'config',
    reason: 'APIFY_API_KEY not configured',
  });
  throw new Error('APIFY_API_KEY not configured');
}

async function readApifyRunId(runRes: Response, route: string): Promise<string> {
  let runData: { data?: { id?: string }; error?: { type?: string; message?: string } } | null = null;
  try {
    runData = (await runRes.json()) as { data?: { id?: string }; error?: { type?: string; message?: string } };
  } catch {
    runData = null;
  }
  const runId = runData?.data?.id;
  if (runRes.ok && runId) return runId;
  const reason = `Failed to start Apify run (HTTP ${runRes.status}: ${runData?.error?.type || ''} ${runData?.error?.message || ''})`.trim();
  await sendAlert({
    key: 'apify:start',
    route,
    status: runRes.status,
    reason,
  });
  throw new Error(reason);
}

async function waitForRun(runId: string, token: string, maxWaitMs = 60000): Promise<any[]> {
  const startTime = Date.now();
  
  while (Date.now() - startTime < maxWaitMs) {
    const statusRes = await fetch(
      `${APIFY_BASE_URL}/actor-runs/${runId}?token=${token}`
    );
    const statusData = await statusRes.json();
    
    if (statusData.data?.status === 'SUCCEEDED') {
      // Get results
      const resultsRes = await fetch(
        `${APIFY_BASE_URL}/actor-runs/${runId}/dataset/items?token=${token}`
      );
      const results = await resultsRes.json();
      // Filter out mock tweets
      return results.filter((r: any) => r.type !== 'mock_tweet');
    }
    
    if (statusData.data?.status === 'FAILED' || statusData.data?.status === 'ABORTED') {
      throw new Error(`Apify run failed: ${statusData.data?.status}`);
    }
    
    // Wait 2 seconds before checking again
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  
  throw new Error('Apify run timed out');
}

export async function fetchTweetsFromProfile(
  handle: string,
  maxTweets = 30,
  sinceDate?: string // ISO date string — minute-precision via Twitter's since_time operator
): Promise<FetchedTweet[]> {
  const token = await requireApifyToken('src/lib/twitter/apify-client.ts');

  const cleanHandle = handle.replace('@', '');

  // Twitter search's `since_time:<unix>` (seconds) gives minute-level precision,
  // unlike `since:YYYY-MM-DD` which returns everything from 00:00 UTC that day
  // and causes same-day duplicate fetches.
  let searchQuery = `from:${cleanHandle}`;
  if (sinceDate) {
    const sinceUnix = Math.floor(new Date(sinceDate).getTime() / 1000);
    searchQuery += ` since_time:${sinceUnix}`;
    console.log(`[Apify] Fetching NEW tweets for @${cleanHandle} since ${sinceDate} (unix ${sinceUnix})...`);
  } else {
    console.log(`[Apify] Fetching tweets for @${cleanHandle} (no date filter)...`);
  }

  // Start the run
  const runRes = await fetch(
    `${APIFY_BASE_URL}/acts/${APIFY_ACTOR_ID}/runs?token=${token}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(tweetSearchInput([searchQuery], maxTweets))
    }
  );
  
  const runId = await readApifyRunId(runRes, 'src/lib/twitter/apify-client.ts');

  console.log(`[Apify] Run started: ${runId}`);
  
  // Wait for results
  const tweets = await waitForRun(runId, token);
  console.log(`[Apify] Got ${tweets.length} tweets for @${cleanHandle}`);

  recordCost({
    supplier: 'apify',
    operation: 'tweet_pull_single',
    cost_cents: apifyCostCents(tweets.length),
    usage_amount: tweets.length,
    usage_unit: 'tweets',
    external_id: runId,
    metadata: { handle: cleanHandle, actor: APIFY_ACTOR_ID },
  });

  return tweets.map((tweet: unknown, index: number) => toFetchedTweet(tweet, index));
}

/**
 * Start a batched Apify run for many handles in one go and return the run_id
 * immediately. Does NOT poll for completion — pair with `collectBatchResults`
 * via a separate cron so we don't burn Vercel function time waiting on Apify.
 */
export async function startBatchRun(
  handles: string[],
  maxTweetsPerHandle = 30,
  /** One ISO date for every handle, or a map keyed by lowercase handle. */
  since?: string | Record<string, string>,
  alertRoute = 'src/lib/twitter/apify-client.ts',
): Promise<{ runId: string; cleanHandles: string[] }> {
  const token = await requireApifyToken(alertRoute);
  if (handles.length === 0) {
    throw new Error('startBatchRun called with no handles');
  }

  const cleanHandles = handles.map((h) => h.replace('@', ''));
  const searchTerms = cleanHandles.map((h) => {
    const iso = typeof since === 'string' ? since : since?.[h.toLowerCase()];
    return iso ? `from:${h} since_time:${Math.floor(new Date(iso).getTime() / 1000)}` : `from:${h}`;
  });

  const totalDesired = handles.length * maxTweetsPerHandle;

  console.log(
    `[Apify BATCH] Starting async run for ${handles.length} handles${typeof since === 'string' ? ` since ${since}` : since ? ' (per-handle since)' : ''} (up to ${totalDesired} tweets)...`,
  );

  const runRes = await fetch(
    `${APIFY_BASE_URL}/acts/${APIFY_ACTOR_ID}/runs?token=${token}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(tweetSearchInput(searchTerms, totalDesired)),
    },
  );

  const runId = await readApifyRunId(runRes, alertRoute);

  console.log(`[Apify BATCH] Run started: ${runId} (will be collected later)`);
  return { runId, cleanHandles };
}

export type CollectResult =
  | { status: 'pending' }
  | { status: 'failed'; reason: string }
  | {
      status: 'completed';
      tweetCount: number;
      tweetsByHandle: Record<string, FetchedTweet[]>;
    };

/**
 * Check status of a previously-started Apify run. If SUCCEEDED, fetch results
 * and group them by the originally-requested handles. Records cost on success.
 */
// Author handle of an Apify tweet item. The actor's output shape has drifted before,
// so try every known field and fall back to the status URL (x.com/<handle>/status/…).
// Oct 2026: ingest silently stored ~0 tweets for a week while Apify returned 10k+/day
// — every item failed the author match.
function tweetAuthor(tweet: any): string {
  const direct =
    tweet?.author?.userName ?? tweet?.author?.username ?? tweet?.author?.screen_name ??
    tweet?.author?.screenName ?? tweet?.user?.screen_name ?? tweet?.user?.username ??
    tweet?.user?.userName ?? tweet?.username ?? tweet?.userName;
  if (typeof direct === 'string' && direct) return direct.replace('@', '').toLowerCase();
  const url = tweet?.url ?? tweet?.twitterUrl ?? tweet?.tweetUrl ?? '';
  const m = typeof url === 'string' ? url.match(/(?:x|twitter)\.com\/([A-Za-z0-9_]+)\/status/) : null;
  return m ? m[1].toLowerCase() : '';
}

export async function collectBatchResults(
  runId: string,
  handles: string[],
): Promise<CollectResult> {
  const token = process.env.APIFY_API_KEY;
  if (!token) {
    throw new Error('APIFY_API_KEY not configured');
  }

  const statusRes = await fetch(
    `${APIFY_BASE_URL}/actor-runs/${runId}?token=${token}`,
  );
  let statusData: { data?: { status?: string; statusMessage?: string }; error?: { type?: string; message?: string } } | null = null;
  try {
    statusData = (await statusRes.json()) as {
      data?: { status?: string };
      error?: { type?: string; message?: string };
    };
  } catch {
    statusData = null;
  }

  // HTTP 401 (dead token) used to surface as "missing data.status" and the
  // collect cron logged it without paging anyone. Keep the vendor code.
  if (!statusRes.ok) {
    const detail = [statusData?.error?.type, statusData?.error?.message].filter(Boolean).join(' ');
    return {
      status: 'failed',
      reason: `Apify HTTP ${statusRes.status}${detail ? `: ${detail}` : ''}`,
    };
  }

  const status = statusData?.data?.status;

  if (!status) {
    return { status: 'failed', reason: 'Apify status response missing data.status' };
  }

  // Apify run statuses: READY, RUNNING, SUCCEEDED, FAILED, ABORTING, ABORTED,
  // TIMING-OUT, TIMED-OUT
  if (status === 'READY' || status === 'RUNNING') {
    return { status: 'pending' };
  }
  const resultsRes = await fetch(
    `${APIFY_BASE_URL}/actor-runs/${runId}/dataset/items?token=${token}`,
  );
  const rawResults = await resultsRes.json().catch(() => []);
  const tweets = (Array.isArray(rawResults) ? rawResults : []).filter(
    (r: any) => r.type !== 'mock_tweet',
  );
  if (status !== 'SUCCEEDED') {
    // Carry Apify's own reason (statusMessage) so alerts say WHY. A FAILED /
    // TIMED-OUT run can still have scraped tweets before dying — salvage them
    // instead of dropping the whole batch (Dec 19: 11 straight FAILED runs).
    const msg = String((statusData as any)?.data?.statusMessage || '').slice(0, 300);
    if (!tweets.length) {
      return { status: 'failed', reason: `Apify run ${status}${msg ? `: ${msg}` : ''}` };
    }
    console.error(`[Apify BATCH] run ${runId} ${status} (${msg}) — salvaging ${tweets.length} items`);
  }

  console.log(
    `[Apify BATCH] Collected ${tweets.length} tweets for run ${runId} across ${handles.length} handles`,
  );

  const cleanHandles = handles.map((h) => h.replace('@', ''));
  const wanted = new Set(cleanHandles.map((h) => h.toLowerCase()));
  const matched = tweets.filter((t: any) => wanted.has(tweetAuthor(t))).length;
  // Diagnostic: Apify returned items but none map to a requested handle → the output
  // shape or query semantics changed. Sample the raw shape into supplier_costs.metadata.
  const unmatched_sample =
    tweets.length > 0 && matched === 0
      ? tweets.slice(0, 3).map((t: any) => ({
          keys: Object.keys(t ?? {}).slice(0, 40),
          author_keys: t?.author ? Object.keys(t.author).slice(0, 30) : null,
          type: t?.type ?? null,
          url: t?.url ?? t?.twitterUrl ?? null,
          author: tweetAuthor(t) || null,
        }))
      : undefined;
  if (unmatched_sample) {
    console.error(`[Apify BATCH] ${tweets.length} items but 0 matched requested handles — sample:`, JSON.stringify(unmatched_sample));
  }

  recordCost({
    supplier: 'apify',
    operation: 'tweet_pull_batched',
    cost_cents: apifyCostCents(tweets.length),
    usage_amount: tweets.length,
    usage_unit: 'tweets',
    external_id: runId,
    metadata: { handles: handles.length, actor: APIFY_ACTOR_ID, matched, ...(unmatched_sample ? { unmatched_sample } : {}) },
  });

  const byHandle: Record<string, FetchedTweet[]> = {};
  for (const h of cleanHandles) {
    byHandle[h.toLowerCase()] = [];
  }

  for (const tweet of tweets) {
    const author = tweetAuthor(tweet);
    if (!author) continue;
    if (!byHandle[author]) continue; // Skip tweets from authors we didn't ask for

    const index = byHandle[author].length;
    byHandle[author].push(toFetchedTweet(tweet, index));
  }

  // Return keyed by original handle casing (so callers can round-trip)
  const keyed: Record<string, FetchedTweet[]> = {};
  for (const h of handles) {
    const clean = h.replace('@', '').toLowerCase();
    keyed[h] = byHandle[clean] || [];
  }

  return { status: 'completed', tweetCount: tweets.length, tweetsByHandle: keyed };
}

/**
 * Synchronous one-shot batch fetch — kept for callers (e.g. validation, ad-hoc
 * tools) that genuinely need to wait inline. The cron pull pipeline now uses
 * the async startBatchRun + collectBatchResults pair instead.
 */
export async function fetchTweetsForMultipleProfiles(
  handles: string[],
  maxTweetsPerHandle = 30,
  sinceDate?: string,
): Promise<Record<string, FetchedTweet[]>> {
  if (handles.length === 0) return {};
  const { runId } = await startBatchRun(handles, maxTweetsPerHandle, sinceDate);

  const startTime = Date.now();
  const maxWaitMs = 120000;
  while (Date.now() - startTime < maxWaitMs) {
    const result = await collectBatchResults(runId, handles);
    if (result.status === 'completed') return result.tweetsByHandle;
    if (result.status === 'failed') {
      throw new Error(`Apify batch failed: ${result.reason}`);
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error('Apify batch timed out');
}

export async function searchTweets(
  query: string,
  maxTweets = 30,
  sinceDate?: string,
): Promise<FetchedTweet[]> {
  const token = await requireApifyToken('src/lib/twitter/apify-client.ts');

  let searchQuery = query;
  if (sinceDate) {
    const sinceUnix = Math.floor(new Date(sinceDate).getTime() / 1000);
    searchQuery = `${query} since_time:${sinceUnix}`;
  }

  console.log(`[Apify] Searching for "${searchQuery}"...`);

  const runRes = await fetch(
    `${APIFY_BASE_URL}/acts/${APIFY_ACTOR_ID}/runs?token=${token}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(tweetSearchInput([searchQuery], maxTweets))
    }
  );
  
  const runId = await readApifyRunId(runRes, 'src/lib/twitter/apify-client.ts');

  const tweets = await waitForRun(runId, token);
  console.log(`[Apify] Got ${tweets.length} tweets for "${query}"`);

  recordCost({
    supplier: 'apify',
    operation: 'tweet_search',
    cost_cents: apifyCostCents(tweets.length),
    usage_amount: tweets.length,
    usage_unit: 'tweets',
    external_id: runId,
    metadata: { query, actor: APIFY_ACTOR_ID },
  });

  return tweets.map((tweet: unknown, index: number) => toFetchedTweet(tweet, index));
}

function countField(value: unknown): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : 0;
  return Number.isFinite(n) ? n : 0;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  return null;
}

/** Map one actor item onto a FetchedTweet. Reply/quote/retweet flags follow the fields the actor emits. */
export function toFetchedTweet(tweet: unknown, index = 0): FetchedTweet {
  const raw = asRecord(tweet) ?? {};
  const mapped = mapActorTweet(raw);
  const conversationId = raw.conversationId;
  const threadId = conversationId == null || conversationId === '' ? null : String(conversationId);
  return {
    twitter_id: raw.id == null ? '' : String(raw.id),
    content: mapped.content,
    posted_at: parseDate(typeof raw.createdAt === 'string' ? raw.createdAt : undefined),
    likes: countField(raw.likeCount),
    retweets: countField(raw.retweetCount),
    replies: countField(raw.replyCount),
    is_retweet: mapped.is_retweet,
    is_reply: mapped.is_reply,
    is_quote_tweet: mapped.is_quote_tweet,
    quoted_tweet_content: mapped.quoted_tweet_content,
    thread_id: threadId,
    thread_position: threadId ? index : null,
    raw_data: raw,
  };
}

function parseDate(dateStr?: string): string {
  if (!dateStr) return new Date().toISOString();
  try {
    return new Date(dateStr).toISOString();
  } catch {
    return new Date().toISOString();
  }
}
// Trigger redeploy 1771525438
