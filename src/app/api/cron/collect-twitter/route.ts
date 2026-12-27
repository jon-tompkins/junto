import { NextRequest, NextResponse } from 'next/server';
import { isPageSlot, sendAlert } from '@/lib/alerts';
import { withCronAlert } from '@/lib/cron-alert';
import { collectBatchResults } from '@/lib/twitter/apify-client';
import {
  listPendingRuns,
  markRunCompleted,
  markRunFailed,
} from '@/lib/db/apify-runs';
import { storeTwitterContent, getRecentContentForSources, selectProfileSynthesisTweets, mapProfileTweets } from '@/lib/db/content-twitter';
import { recordRetweetSupports, updateSourceProfile } from '@/lib/synthesis/profile-updater';
import { getSourcesMissingOrStaleProfiles, getSourceProfile } from '@/lib/db/source-analyst-profiles';
import { getSupabase } from '@/lib/db/client';
import { countRecentTwitterIngests, twitterIngestStaleHours } from '@/lib/twitter/ingest-freshness';

export const maxDuration = 300; // 5 minutes

// Re-synthesize a source's analyst profile (Haiku) at most once per day. Pulls
// now run every ~30 min, but profile inference is decoupled from pull cadence —
// analyst stances don't move minute-to-minute, so daily keeps cost flat.
// Weekly (Dec 27 cost review: daily re-synth was ~46% of Anthropic spend).
// Override with PROFILE_RESYNTH_DAYS.
// A week of posts needs a wider sample than a day did.
const WEEKLY_SAMPLE = { recent: 40, topEngagement: 20 };
const PROFILE_RESYNTH_MS = (Number(process.env.PROFILE_RESYNTH_DAYS) || 7) * 24 * 60 * 60 * 1000;

// The actor sometimes "succeeds" with no or almost no tweets for the whole roster.
// For batches this large, zero tweets = failed; under 5% of handles = re-read next pull.
const EMPTY_RUN_MIN_HANDLES = 50;
const SPARSE_RUN_RATIO = 0.05;

// GET /api/cron/collect-twitter — poll Apify for pending batch runs and ingest
// any that have finished. Pairs with /api/cron/pull-content which only kicks
// off the Apify run; this endpoint does the storage half asynchronously so we
// don't blow Vercel's function-timeout budget on long Apify scrapes.
async function cronGet(req: NextRequest) {
  try {
    const cronSecret = process.env.CRON_SECRET;
    if (!cronSecret) {
      console.error('[collect-twitter] CRON_SECRET is not set — refusing to run');
      return NextResponse.json({ error: 'Cron not configured' }, { status: 500 });
    }
    const authHeader = req.headers.get('authorization');
    if (authHeader !== `Bearer ${cronSecret}`) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const supabase = getSupabase();
    const pending = await listPendingRuns();

    console.log(`[collect-twitter] Checking ${pending.length} pending Apify run(s)...`);

    const summary: Array<{
      run_id: string;
      status: string;
      tweets?: number;
      stored?: number;
      handles?: number;
      error?: string;
    }> = [];

    let totalStored = 0;
    let totalFetched = 0;
    let processedCount = 0;

    // Collect profile update tasks so we can await them all before responding.
    // Fire-and-forget was getting killed by Vercel before Haiku could finish.
    const profileTasks: Array<{ sourceId: string; handle: string; tweets: any[] }> = [];

    for (const run of pending) {
      const handles = Object.keys(run.handle_source_map);
      // Cap: a run still pending after 6h is dead (Apify results expire) — fail it
      // instead of polling it forever.
      if (Date.now() - new Date(run.started_at).getTime() > 6 * 3.6e6) {
        await markRunFailed(run.id, 'timed out: still pending after 6h');
        await alertApifyCollectFailure('timed out: still pending after 6h');
        summary.push({ run_id: run.run_id, status: 'failed', handles: handles.length, error: 'timed out after 6h' });
        processedCount += 1;
        continue;
      }
      try {
        const result = await collectBatchResults(run.run_id, handles);

        if (result.status === 'pending') {
          summary.push({ run_id: run.run_id, status: 'pending', handles: handles.length });
          continue;
        }

        if (result.status === 'failed') {
          await markRunFailed(run.id, result.reason);
          console.error(`[collect-twitter] Run ${run.run_id} failed: ${result.reason}`);
          await alertApifyCollectFailure(result.reason);
          summary.push({
            run_id: run.run_id,
            status: 'failed',
            handles: handles.length,
            error: result.reason,
          });
          processedCount += 1;
          continue;
        }

        // A full roster returning nothing is an upstream glitch, not a quiet hour.
        // Fail it so the next pull reaches back over this window (pull-window.ts).
        if (result.tweetCount === 0 && handles.length >= EMPTY_RUN_MIN_HANDLES) {
          const reason = `empty result for ${handles.length} handles`;
          await markRunFailed(run.id, reason);
          console.warn(`[collect-twitter] Run ${run.run_id}: ${reason}`);
          summary.push({ run_id: run.run_id, status: 'failed', handles: handles.length, error: reason });
          processedCount += 1;
          continue;
        }

        // SUCCEEDED — ingest per-source
        let runStored = 0;
        const storeErrors: string[] = [];
        for (const handle of handles) {
          const sourceId = run.handle_source_map[handle];
          if (!sourceId) continue;
          const tweets = result.tweetsByHandle[handle] || [];

          try {
            const stored = await storeTwitterContent(
              sourceId,
              tweets.map((t) => ({
                twitter_id: t.twitter_id,
                content: t.content,
                posted_at: t.posted_at,
                likes: t.likes,
                retweets: t.retweets,
                replies: t.replies,
                is_retweet: t.is_retweet,
                is_reply: t.is_reply,
                thread_id: t.thread_id ?? undefined,
                raw_data: t.raw_data,
              })),
            );

            // Backfill avatar_url and display_name from tweet author data
            const firstTweetWithAuthor = tweets.find((t) => (t.raw_data as any)?.author?.profilePicture);
            const authorData = firstTweetWithAuthor ? (firstTweetWithAuthor.raw_data as any).author : null;
            const profileUpdate: Record<string, string> = { updated_at: new Date().toISOString() };
            if (authorData?.profilePicture) profileUpdate.avatar_url = authorData.profilePicture;
            if (authorData?.name) profileUpdate.display_name = authorData.name;

            await supabase
              .from('sources')
              .update(profileUpdate)
              .eq('id', sourceId);

            runStored += stored;
            console.log(`[collect-twitter] @${handle}: ${tweets.length} fetched, ${stored} stored`);

            if (stored > 0) {
              profileTasks.push({ sourceId, handle, tweets });
            }
          } catch (err) {
            const errMsg = err instanceof Error ? err.message : 'Unknown error';
            console.error(`[collect-twitter] Store error @${handle}:`, errMsg);
            storeErrors.push(`@${handle} (${tweets.length}): ${errMsg}`);
          }
        }

        // Either note makes the next pull re-read this window (pull-window.ts).
        const sparse = handles.length >= EMPTY_RUN_MIN_HANDLES && result.tweetCount < handles.length * SPARSE_RUN_RATIO;
        const note = storeErrors.length
          ? `${storeErrors.length}/${handles.length} handles failed to store — ${storeErrors.slice(0, 5).join(' | ')}`
          : sparse
            ? `sparse result: ${result.tweetCount} tweets for ${handles.length} handles`
            : undefined;
        await markRunCompleted(run.id, note);
        totalStored += runStored;
        totalFetched += result.tweetCount;
        processedCount += 1;
        summary.push({
          run_id: run.run_id,
          status: 'completed',
          tweets: result.tweetCount,
          stored: runStored,
          handles: handles.length,
        });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : 'Unknown error';
        console.error(`[collect-twitter] Error for run ${run.run_id}:`, errMsg);
        await alertApifyCollectFailure(errMsg);
        summary.push({
          run_id: run.run_id,
          status: 'error',
          handles: handles.length,
          error: errMsg,
        });
      }
    }

    // Await all profile updates from this cycle's new tweets — but only re-synth
    // a source whose profile is older than PROFILE_RESYNTH_MS, so frequent pulls
    // don't trigger Haiku on every ingest. New tweets are already stored; the
    // profile just catches up once a week.
    for (const { sourceId, handle } of profileTasks) {
      try {
        const existing = await getSourceProfile(sourceId);
        if (
          existing &&
          Date.now() - new Date(existing.last_updated).getTime() < PROFILE_RESYNTH_MS
        ) {
          continue;
        }
        // Re-synth over the FULL window since the last profile update (recency-first),
        // not just this 10-min cycle's newly-stored tweets. Profiles re-synth ~once/week,
        // so mentions that landed in the day's other (throttled) cycles would otherwise
        // never be seen and last_mentioned would read stale despite active tweeting.
        const windowHours = existing
          ? Math.min(
              336,
              Math.max(48, Math.ceil((Date.now() - new Date(existing.last_updated).getTime()) / 3_600_000) + 6)
            )
          : 336;
        const windowRows = await getRecentContentForSources([sourceId], windowHours);
        const tweets = selectProfileSynthesisTweets(windowRows, WEEKLY_SAMPLE);
        const mapped = mapProfileTweets(windowRows);
        // Position sampling drops pure retweets. A window of only retweets
        // still records unscored supports, and does not call the model or
        // move last_updated. A source with no profile is not given one here.
        if (tweets.length === 0) {
          await recordRetweetSupports(sourceId, handle, mapped);
          continue;
        }
        await updateSourceProfile(sourceId, handle, tweets, mapped);
      } catch (err) {
        console.warn(
          `[collect-twitter] Profile update failed for @${handle}:`,
          err instanceof Error ? err.message : err,
        );
      }
    }

    // Sweep for sources with no profile or a stale one (>8d), capped at 3 per cycle
    try {
      const missing = await getSourcesMissingOrStaleProfiles();
      const toSeed = missing.slice(0, 3);
      for (const src of toSeed) {
        const recent = await getRecentContentForSources([src.id], 336);
        const tweets = selectProfileSynthesisTweets(recent, WEEKLY_SAMPLE);
        const mapped = mapProfileTweets(recent);
        if (tweets.length > 0) {
          console.log(`[collect-twitter] Seeding missing profile for @${src.handle_or_url} from ${tweets.length} stored tweets`);
          await updateSourceProfile(src.id, src.handle_or_url, tweets, mapped);
        } else {
          await recordRetweetSupports(src.id, src.handle_or_url, mapped);
        }
      }
    } catch (err) {
      console.warn('[collect-twitter] Missing-profile sweep error:', err instanceof Error ? err.message : err);
    }

    console.log(
      `[collect-twitter] Done. Processed ${processedCount}/${pending.length} runs. ${totalFetched} tweets fetched, ${totalStored} stored.`,
    );

    // Dead-man's switch. collect-twitter already runs every 10 minutes, so this
    // does not need a new vercel.json cron. Pages when no real tweet has been
    // posted into content_twitter within TWITTER_INGEST_STALE_HOURS (default 3).
    await alertIfNoRecentTwitterIngest(supabase);

    return NextResponse.json({
      success: true,
      pending: pending.length,
      processed: processedCount,
      total_fetched: totalFetched,
      total_stored: totalStored,
      runs: summary,
    });
  } catch (error) {
    console.error('[collect-twitter] Fatal error:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 },
    );
  }
}

async function alertApifyCollectFailure(reason: string): Promise<void> {
  // Hourly Apify failures used to page every run; page once per 6h instead.
  if (!isPageSlot()) {
    console.warn('[collect-twitter] apify failure (alert throttled):', reason);
    return;
  }
  const http = reason.match(/\bHTTP\s+([1-5]\d{2})\b/i);
  const runStatus = reason.match(/Apify run ([A-Za-z0-9_-]+)/);
  await sendAlert({
    key: 'apify:collect',
    route: '/api/cron/collect-twitter',
    status: http ? Number(http[1]) : runStatus ? runStatus[1] : 'failed',
    reason,
  });
}

async function alertIfNoRecentTwitterIngest(
  supabase: ReturnType<typeof getSupabase>,
): Promise<void> {
  try {
    const hours = twitterIngestStaleHours();
    const since = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
    const { count, error } = await countRecentTwitterIngests(supabase, since);
    if (error) {
      console.warn('[collect-twitter] ingest freshness check failed:', error);
      return;
    }
    if (count > 0) return;
    // Page at onset (newest tweet only just crossed the threshold), then once
    // per 6h while it stays stale, instead of every 30-minute run.
    const { data: newest } = await supabase
      .from('content_twitter')
      .select('posted_at')
      .not('twitter_id', 'like', 'yt-%')
      .order('posted_at', { ascending: false })
      .limit(1);
    const newestMs = newest?.[0]?.posted_at ? new Date(newest[0].posted_at).getTime() : 0;
    const ageH = newestMs ? (Date.now() - newestMs) / 3_600_000 : Infinity;
    const onset = ageH < hours + 0.6;
    if (!onset && !isPageSlot()) return;
    await sendAlert({
      key: 'twitter:ingest-stale',
      route: '/api/cron/collect-twitter',
      status: 'stale',
      reason: `No non-YouTube content_twitter rows with posted_at in the last ${hours}h` + (Number.isFinite(ageH) ? ` (newest ${ageH.toFixed(1)}h ago)` : ''),
    });
  } catch (err) {
    console.warn(
      '[collect-twitter] ingest freshness check failed:',
      err instanceof Error ? err.message : err,
    );
  }
}

export const GET = withCronAlert('/api/cron/collect-twitter', cronGet);
