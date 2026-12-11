import { getAnthropic, HAIKU_MODEL } from './client';
import { getSourceProfile, updateProfileSupports, upsertSourceProfile, recordCallOutcomes, type PositionEntry, type CallOutcome, type SourceAnalystProfile } from '../db/source-analyst-profiles';
import { fetchCurrentPrice, fetchPriceAtOrAfter, fetchEntryContext, fetchBenchmarkReturn, reconcileEntry, resolveCallInstrument, reactionFields, isPriceable, type PriceOpts } from '../prices';
import { guardExtractedPosition, isAlwaysPrivateKey, isUnpricedCall } from '../instruments';
import { recordCost, anthropicHaikuCostCents } from '../costs';
import { POSITION_EXPIRY_DAYS, positionAgeDays } from '../position-freshness';
import {
  countRawMentions,
  earliestRawMention,
  EXTRACTION_USER_INSTRUCTION,
  formatExtractionTweetBlock,
  latestRawMention,
  quotedTextOnlyEvidence,
  ownCashtagCounts,
  PROFILE_EXTRACTION_SYSTEM_PROMPT,
  type StanceTweet,
} from './tweet-stance';
import { resolveEmittedPositions, themeKeysForPrompt } from '../positions/theme-keys';
import {
  extractRetweetSupports,
  isReservedProfileKey,
  mergeSupports,
  planSupportsOnlyWrite,
  type SupportEntry,
} from './supports';
interface ProfileUpdateResult {
  summary: string | null;
  positions: Record<string, PositionEntry>;
  changed: boolean;
}

// Retweets in the scan window, merged onto the supports already stored.
// This does not read or write position fields.
function nextSupports(
  existing: SourceAnalystProfile | null,
  tweets: StanceTweet[],
  handle: string,
): SupportEntry[] {
  return mergeSupports(
    existing?.supports ?? [],
    extractRetweetSupports(tweets, handle, Object.keys(existing?.positions ?? {})),
  );
}

// Later of two ISO dates (either may be null/undefined).
function maxDate(a?: string | null, b?: string | null): string | undefined {
  const da = a ? new Date(a).getTime() : NaN;
  const db = b ? new Date(b).getTime() : NaN;
  if (Number.isNaN(da) && Number.isNaN(db)) return undefined;
  if (Number.isNaN(da)) return b ?? undefined;
  if (Number.isNaN(db)) return a ?? undefined;
  return da >= db ? (a as string) : (b as string);
}

// Conviction is only re-judged after this many new mentions accrue since the last
// judgment (or immediately on a new position / stance flip). Keeps conviction stable
// and, once positions are per-row, avoids an LLM call on every passing mention.
const CONVICTION_RECHECK_MENTIONS = 5;

// Carry existing positions forward, advancing last_mentioned from a raw-text scan
// of the account's own posts in the window (cashtag / bare symbol / alias;
// retweets ignored) so staleness tracks actual tweeting regardless of what the
// LLM returns. Stale positions persist until POSITION_EXPIRY_DAYS without any mention.
// Used by BOTH the normal path and the parse-failure fallback — the latter is
// what keeps position-dense accounts (whose synthesis output truncates past
// max_tokens) from freezing as stale.
function carryOverExistingPositions(
  existingPositions: Record<string, PositionEntry> | undefined,
  rawScanTweets: StanceTweet[],
): Record<string, PositionEntry> {
  const enriched: Record<string, PositionEntry> = {};
  if (!existingPositions) return enriched;
  for (const [ticker, pos] of Object.entries(existingPositions)) {
    const rawMention = latestRawMention(rawScanTweets, ticker, pos.aliases);
    const effectiveLastMentioned = maxDate(pos.last_mentioned || pos.since, rawMention);
    const daysOld = positionAgeDays({
      last_mentioned: effectiveLastMentioned || pos.last_mentioned,
      since: pos.since,
    });
    if (daysOld != null && daysOld < POSITION_EXPIRY_DAYS) {
      // Uptick the mechanical mention counter for mentions on days after the old
      // watermark (idempotent). If nothing new, keep the entry untouched.
      const added = countRawMentions(rawScanTweets, ticker, pos.aliases, pos.last_mentioned || pos.since);
      enriched[ticker] = added > 0
        ? { ...pos, last_mentioned: effectiveLastMentioned, mentions: (pos.mentions ?? 0) + added }
        : pos;
    }
  }
  return enriched;
}

export async function updateSourceProfile(
  sourceId: string,
  handle: string,
  newTweets: StanceTweet[],
  // Full recent-window tweets for the raw-text last_mentioned scan. The LLM only
  // sees the bounded `newTweets` sample, but staleness must be computed over EVERY
  // own post in the window — otherwise a position mentioned in a tweet that didn't
  // make the sample reads stale despite active tweeting (esp. high-volume,
  // position-dense accounts). Retweets are not mentions. Defaults to `newTweets`
  // when a caller doesn't pass it.
  rawScanTweets: StanceTweet[] = newTweets,
): Promise<ProfileUpdateResult> {
  const existing = await getSourceProfile(sourceId);
  const supports = nextSupports(existing, rawScanTweets, handle);

  const tweetBlock = formatExtractionTweetBlock(newTweets);

  // Cashtags in this account's own text only — retweets and quoted text are not
  // their stance, so they must not enter the hint (the model is told to return
  // every hint cashtag that is their own view). Private-company stand-ins
  // ($ANT for Anthropic) are dropped so the model is not told to emit them.
  const cashtagCounts = ownCashtagCounts(newTweets);
  for (const sym of [...cashtagCounts.keys()]) {
    if (isAlwaysPrivateKey(sym)) cashtagCounts.delete(sym);
  }
  const cashtagHint = cashtagCounts.size
    ? `\nCashtags mentioned (symbol × count): ${[...cashtagCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([s, n]) => `$${s}×${n}`)
        .join(', ')}`
    : '';

  // Compact context: ticker(stance,cN). Enough for the model to judge deltas +
  // avoid dupes, without paying to serialize the full positions blob (which for
  // 100-position accounts is a large input cost). Metadata (aliases/asset_class/
  // note) is preserved in code on carry-over, so it need not be re-sent.
  const existingBlock = existing
    ? `Current summary: ${existing.summary || 'none'}\nCurrently tracked (ticker: stance, conviction 1-5): ${
        Object.entries(existing.positions || {})
          .map(([t, p]) => `${t}(${p.stance},c${p.conviction ?? 1})`)
          .join(', ') || 'none'
      }`
    : 'No existing profile.';

  const themeKeys = themeKeysForPrompt(existing?.positions);
  const themeKeyHint = themeKeys.length
    ? `\nExisting theme keys — when the tweets discuss one of these, return that exact string (do not invent a new spelling, plural, or separator): ${themeKeys.join(', ')}`
    : '';

  const client = getAnthropic();
  const response = await client.messages.create({
    model: HAIKU_MODEL,
    // Position-dense accounts (60-80+ positions) emit large JSON; 4096 truncated
    // it → parse failure → frozen stale profile. 8192 covers the vast majority;
    // the raw-scan fallback (see catch block) keeps staleness correct beyond that.
    max_tokens: 8192,
    system: PROFILE_EXTRACTION_SYSTEM_PROMPT,
    messages: [
      {
        role: 'user',
        content: `Handle: @${handle}\n\n${existingBlock}${themeKeyHint}${cashtagHint}\n\nNew tweets:\n${tweetBlock}\n\n${EXTRACTION_USER_INSTRUCTION}`,
      },
    ],
  });

  // Record inference cost
  const inputTokens = (response as any).usage?.input_tokens ?? 0;
  const outputTokens = (response as any).usage?.output_tokens ?? 0;
  recordCost({
    supplier: 'anthropic',
    operation: 'source_profile_synthesis',
    cost_cents: anthropicHaikuCostCents(inputTokens, outputTokens),
    usage_amount: inputTokens + outputTokens,
    usage_unit: 'tokens',
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    metadata: { source_id: sourceId, handle, model: HAIKU_MODEL },
  });

  const raw = response.content
    .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
    .map((b) => b.text)
    .join('');

  let parsed: { summary: string | null; positions: Record<string, { stance: PositionEntry['stance']; note?: string; mentioned_in_tweets?: boolean; conviction?: number; aliases?: string[]; asset_class?: PositionEntry['asset_class'] }> };
  try {
    const stripped = raw.replace(/^```(?:json)?\n?/, '').replace(/\n?```$/, '').trim();
    const match = stripped.match(/\{[\s\S]*\}/);
    if (!match) throw new Error('no JSON object found');
    parsed = JSON.parse(match[0]);
  } catch (err) {
    console.warn(
      `[profile-updater] Failed to parse JSON for @${handle}, stop_reason=${(response as any).stop_reason}, raw len=${raw.length}. Falling back to raw-scan staleness update.`,
    );
    // Don't freeze the profile on a bad/truncated LLM response (common on
    // position-dense accounts that blow past max_tokens). Still advance
    // last_mentioned for existing positions via the full-window raw scan and
    // persist it, so staleness stays correct even when synthesis fails.
    const carried = carryOverExistingPositions(existing?.positions, rawScanTweets);
    // A truncated model response still records retweet supports. Empty carried
    // positions must not be synced: that would delete source_positions rows.
    if (Object.keys(carried).length) {
      await upsertSourceProfile(sourceId, existing?.summary ?? null, carried, supports);
    } else if (existing) {
      // Supports only. Do not bump last_updated, and do not insert a profile
      // for a source that does not have one yet.
      const plan = planSupportsOnlyWrite({
        hasProfile: true,
        lastUpdated: existing.last_updated,
        positions: existing.positions as Record<string, unknown>,
        existingSupports: existing.supports ?? [],
        tweets: rawScanTweets,
        handle,
      });
      if (plan) await updateProfileSupports(sourceId, plan.patch.positions);
    }
    return { summary: existing?.summary ?? null, positions: carried, changed: false };
  }

  const today = new Date().toISOString().split('T')[0];

  // Start with carried-over existing positions (raw-scan advances last_mentioned;
  // stale ones persist until POSITION_EXPIRY_DAYS). Model positions override below.
  const enriched: Record<string, PositionEntry> = carryOverExistingPositions(existing?.positions, rawScanTweets);

  // One storage key per theme. A new spelling updates an existing stored
  // spelling (never a normalized comparison key). Two spellings in this
  // response resolve the same way regardless of object order. Rows already
  // duplicated in the blob stay until a separate cleanup.
  const resolved = resolveEmittedPositions(parsed.positions || {}, existing?.positions);

  // Process Claude's returned positions — these override the carry-over.
  // `supports` is reserved for the retweet bucket and is not a position.
  await Promise.all(
    [...resolved.entries()].filter(([ticker]) => !isReservedProfileKey(ticker)).map(async ([ticker, pos]) => {
      const prev = existing?.positions?.[ticker];
      const stanceFlipped = prev && prev.stance !== pos.stance;

      // since: never changes for same stance; resets only on a flip
      const since = (prev && !stanceFlipped) ? prev.since : today;
      // Merge model aliases with any previously stored ones (dedup, cap 3).
      // Aliases never decide whether a ticker-shaped key is private.
      let aliases = Array.from(new Set([...(pos.aliases || []), ...(prev?.aliases || [])].filter(Boolean))).slice(0, 3);
      const guarded = guardExtractedPosition(ticker, pos.asset_class || prev?.asset_class);
      if (guarded.company) {
        aliases = Array.from(new Set([guarded.company, ...aliases])).slice(0, 3);
      }
      const asset_class = guarded.priceable ? (pos.asset_class || prev?.asset_class) : 'sector';
      // last_mentioned: if the model surfaced this position it was mentioned →
      // today. Otherwise carry previous, but still advance if a raw-text scan
      // of the account's own posts (cashtag/name, never a retweet) finds a
      // mention the model didn't flag.
      const modelLastMentioned = pos.mentioned_in_tweets
        ? today
        : (prev?.last_mentioned || prev?.since || today);
      const last_mentioned = maxDate(modelLastMentioned, latestRawMention(rawScanTweets, ticker, aliases)) || today;

      // Mechanical mention counter: uptick for mentions on days after the prev
      // watermark (idempotent). Base off prev so carry-over and this override agree.
      const mentions = (prev?.mentions ?? 0) + countRawMentions(rawScanTweets, ticker, aliases, prev?.last_mentioned || prev?.since);

      // Conviction (1–5) is the MODEL's judged strength — NOT a mention counter. To
      // keep it stable (and, once positions are processed per-row, cheap), only
      // (re)judge on a NEW position, a stance FLIP, or once the position has accrued
      // CONVICTION_RECHECK_MENTIONS new mentions since the last judgment. Otherwise
      // carry prior conviction. conviction_mentions = `mentions` at the last judgment.
      const modelConv = (typeof pos.conviction === 'number' && Number.isFinite(pos.conviction))
        ? Math.max(1, Math.min(5, Math.round(pos.conviction)))
        : null;
      let conviction: number;
      let conviction_mentions: number;
      if (!prev || stanceFlipped) {
        conviction = modelConv ?? 1;
        conviction_mentions = mentions;
      } else if (modelConv != null && mentions - (prev.conviction_mentions ?? 0) >= CONVICTION_RECHECK_MENTIONS) {
        conviction = modelConv;
        conviction_mentions = mentions;
      } else {
        conviction = prev.conviction ?? 1;
        conviction_mentions = prev.conviction_mentions ?? 0;
      }

      // A flip is a new call — reset entry (matching the reset `since`) so its
      // return is measured from the flip, not the old stance. Entry is priced off
      // the OPENING CALL: the earliest post in this batch that mentions the asset,
      // using the first tradable price at/after that instant (next-session open /
      // first daily bar). This replaces the old "live quote at synthesis time",
      // which was wrong for after-hours calls and undated. Carry a prior entry
      // (price + anchor) unchanged when the stance holds.
      let entry_price = (prev && !stanceFlipped) ? (prev.entry_price ?? null) : null;
      let entry_at = (prev && !stanceFlipped) ? (prev.entry_at ?? null) : null;
      const entry_tweet_id = (prev && !stanceFlipped) ? (prev.entry_tweet_id ?? null) : null;
      // Still-private names, and calls that start before a listing, get no new
      // price. A price already stored is left in place (no backfill); the read
      // path hides it and does not score it. Themes that collide with a real
      // ticker ("AI" → C3.ai) stay unpriced too.
      const priceOpts: PriceOpts = { assetClass: asset_class || null, analystPosition: true };
      const signalTs = (!prev || stanceFlipped || entry_price == null)
        ? earliestRawMention(rawScanTweets, ticker, aliases)
        : null;
      const priceWhen = (prev && !stanceFlipped) ? (prev.since || prev.entry_at || signalTs) : (signalTs || since);
      if (!guarded.priceable || isUnpricedCall(ticker, priceWhen) || !isPriceable(ticker, priceOpts.assetClass)) {
        if (!prev || stanceFlipped) { entry_price = null; entry_at = null; }
      } else if (entry_price == null) {
        if (signalTs) {
          const priced = await fetchPriceAtOrAfter(ticker, signalTs, priceOpts);
          if (priced != null) {
            entry_price = priced;
            entry_at = signalTs;
          }
        }
        // Fallback: no dated own-text signal, or Yahoo had no bar → live quote,
        // no anchor. Skip it when the ticker appears only in quoted text: that
        // is someone else's words, so it must not receive an entry price.
        if (entry_price == null && !quotedTextOnlyEvidence(rawScanTweets, ticker, aliases)) {
          const price = await fetchCurrentPrice(ticker, priceOpts);
          if (price != null) entry_price = price;
        }
      }

      enriched[ticker] = {
        stance: pos.stance,
        since,
        last_mentioned,
        conviction,
        conviction_mentions,
        ...(mentions > 0 ? { mentions } : {}),
        ...(pos.note ? { note: pos.note } : {}),
        ...(entry_price != null ? { entry_price } : {}),
        ...(entry_at != null ? { entry_at } : {}),
        ...(entry_tweet_id != null ? { entry_tweet_id } : {}),
        ...(prev?.target_price != null ? { target_price: prev.target_price } : {}),
        ...(aliases.length ? { aliases } : {}),
        ...(asset_class ? { asset_class } : {}),
      };
    }),
  );

  // Capture closed calls for hit-rate tracking: a previously tracked ticker
  // that flipped stance or dropped out of the final map has ended a call.
  // Best-effort — never let logging break synthesis.
  const closeEvents: { ticker: string; prev: PositionEntry; reason: CallOutcome['close_reason'] }[] = [];
  if (existing?.positions) {
    for (const [ticker, prev] of Object.entries(existing.positions)) {
      const now = enriched[ticker];
      if (!now) {
        const daysOld = positionAgeDays(prev);
        closeEvents.push({ ticker, prev, reason: daysOld != null && daysOld >= POSITION_EXPIRY_DAYS ? 'stale' : 'dropped' });
      } else if (now.stance !== prev.stance) {
        closeEvents.push({ ticker, prev, reason: 'flip' });
      }
    }
  }

  if (closeEvents.length > 0) {
    try {
      const outcomes = await Promise.all(
        closeEvents.map(async ({ ticker, prev, reason }): Promise<CallOutcome> => {
          // An unpriced call closes unscored. Do not turn a hidden entry into a win or a loss.
          if (isUnpricedCall(ticker, prev.since || prev.entry_at) || !isPriceable(ticker, prev.asset_class)) {
            return {
              source_id: sourceId,
              ticker,
              stance: prev.stance,
              entry_price: null,
              entry_date: prev.since ?? null,
              exit_price: null,
              return_pct: null,
              outcome: 'unscored',
              close_reason: reason,
              pre_move_pct: null,
              pre_move_z: null,
              is_reaction: null,
              benchmark_return_pct: null,
              alpha_pct: null,
            };
          }
          const signalTs = prev.entry_at || prev.since;
          // CVX/CAKE: close on the series the entry came from (token vs stock).
          const instrument = await resolveCallInstrument(ticker, prev.entry_price, signalTs, prev.asset_class || null).catch(() => undefined);
          const closeOpts: PriceOpts = { assetClass: prev.asset_class || null, analystPosition: true, instrument };
          const exit = await fetchCurrentPrice(ticker, closeOpts);
          const sign = prev.stance === 'bearish' ? -1 : 1;
          const directional = prev.stance === 'bullish' || prev.stance === 'bearish';
          // Entry context first so the entry can be checked against the same
          // price series the exit comes from (instrument mixups / bad prints).
          const ctx = directional && signalTs ? await fetchEntryContext(ticker, signalTs, closeOpts).catch(() => null) : null;
          const entryPrice = reconcileEntry(prev.entry_price ?? null, ctx?.entry ?? null).entry ?? prev.entry_price ?? null;
          let return_pct: number | null = null;
          if (exit != null && entryPrice) {
            return_pct = ((exit - entryPrice) / entryPrice) * 100 * sign;
          }
          let outcome: CallOutcome['outcome'];
          if (return_pct == null || !directional) outcome = 'unscored';
          else if (return_pct > 0.5) outcome = 'win';
          else if (return_pct < -0.5) outcome = 'loss';
          else outcome = 'flat';

          // Reaction flag + alpha vs SPY/BTC. Anchored to the same signal instant the
          // entry was priced off. Best-effort: a price miss leaves these null.
          let context = reactionFields(null, 0);
          let benchmark_return_pct: number | null = null;
          if (directional && signalTs) {
            const bm = await fetchBenchmarkReturn(ticker, signalTs, undefined, instrument).catch(() => null);
            context = reactionFields(ctx?.preMove ?? null, sign);
            if (bm != null) benchmark_return_pct = bm * sign;
          }
          return {
            source_id: sourceId,
            ticker,
            stance: prev.stance,
            entry_price: entryPrice,
            entry_date: prev.since ?? null,
            exit_price: exit,
            return_pct,
            outcome,
            close_reason: reason,
            ...context,
            benchmark_return_pct,
            alpha_pct: return_pct != null && benchmark_return_pct != null ? return_pct - benchmark_return_pct : null,
          };
        }),
      );
      await recordCallOutcomes(outcomes);
    } catch (err) {
      console.warn(`[profile-updater] failed to record call outcomes for @${handle}:`, err);
    }
  }

  // Never let a blank model summary erase a real one. Positions are delta-only, and
  // Haiku 5.5 started treating the summary the same way (returning null when nothing
  // changed) — which wiped ~40 profile summaries on Oct 8 2026.
  const summary = parsed.summary?.trim() || existing?.summary || null;
  await upsertSourceProfile(sourceId, summary, enriched, supports);

  return { summary, positions: enriched, changed: true };
}

/**
 * Record retweet supports without a model call, without touching
 * source_positions, and without moving last_updated. A source with no
 * profile is left alone so the missing-profile sweep can still seed it
 * from its own posts.
 */
export async function recordRetweetSupports(
  sourceId: string,
  handle: string,
  tweets: StanceTweet[],
): Promise<void> {
  const existing = await getSourceProfile(sourceId);
  const plan = planSupportsOnlyWrite({
    hasProfile: !!existing,
    lastUpdated: existing?.last_updated,
    positions: (existing?.positions ?? {}) as Record<string, unknown>,
    existingSupports: existing?.supports ?? [],
    tweets,
    handle,
  });
  if (!plan) return;
  await updateProfileSupports(sourceId, plan.patch.positions);
}
