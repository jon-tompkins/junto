/**
 * Relative engagement: how a tweet is doing against what its own account usually gets
 * at the same age.
 *
 * Likes/retweets are a snapshot from the pull that stored the tweet (fetched_at), often
 * minutes after posting, and are not refreshed later. Ranking on the raw counts favors
 * big accounts and tweets that happened to be up longer before the pull.
 */

export interface EngagementRow {
  posted_at: string;
  fetched_at?: string | null;
  likes?: number | null;
  retweets?: number | null;
  is_reply?: boolean | null;
  is_retweet?: boolean | null;
  content?: string | null;
}

const MIN = 60_000;
// Share of "settled" engagement a tweet has by a given age. Fit on 21 days of stored
// posts (Dec 2026): 22 min ≈ 0.3x, 52 min ≈ 0.5x, 105 min ≈ 1x of the ~2h average.
const GROWTH_MINUTES = 75;
const MIN_GROWTH = 0.05;
// Likes-equivalents added to both sides so 3 likes vs a usual 1 isn't "3x".
const SMOOTHING = 10;
// Counts from the first minutes are mostly zero; don't learn an account's usual from them.
const BASELINE_MIN_AGE_MINUTES = 15;
const BASELINE_MIN_POSTS = 5;
/** Score for tweets we can't judge: about a usual post for the account. */
export const NEUTRAL_SIGNAL = 1;

const raw = (r: EngagementRow) => (r.likes ?? 0) + (r.retweets ?? 0) * 1.5;

// A retweet row carries the ORIGINAL post's counts, which say nothing about this account.
const isRetweet = (r: EngagementRow) => r.is_retweet === true || (r.content ?? '').startsWith('RT @');

function ageMinutes(r: EngagementRow): number {
  const age = (Date.parse(r.fetched_at ?? '') - Date.parse(r.posted_at)) / MIN;
  return Number.isFinite(age) ? Math.max(0, age) : Infinity; // unknown pull time: treat as settled
}

export function growthAt(minutes: number): number {
  return Math.max(MIN_GROWTH, 1 - Math.exp(-minutes / GROWTH_MINUTES));
}

/**
 * The account's usual settled engagement, or null with too few posts to tell.
 * Log-average, so one viral post doesn't make everything else look weak.
 */
export function usualEngagement(rows: EngagementRow[]): number | null {
  const own = rows.filter((r) => !isRetweet(r) && ageMinutes(r) >= BASELINE_MIN_AGE_MINUTES);
  const posts = own.filter((r) => !r.is_reply);
  const sample = posts.length >= BASELINE_MIN_POSTS ? posts : own;
  if (sample.length < BASELINE_MIN_POSTS) return null;
  const logs = sample.map((r) => Math.log1p(raw(r) / growthAt(ageMinutes(r))));
  return Math.expm1(logs.reduce((a, b) => a + b, 0) / logs.length);
}

/** 1 = a usual post for this account at this age; 2 = about twice that. */
export function relativeEngagement(row: EngagementRow, usual: number | null | undefined): number {
  if (usual == null || isRetweet(row)) return NEUTRAL_SIGNAL;
  return (raw(row) + SMOOTHING) / (usual * growthAt(ageMinutes(row)) + SMOOTHING);
}
