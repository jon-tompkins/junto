import { getSupabase } from './client';
import { sharedCache } from '@/lib/shared-cache';
import { activePositions, isPositionActive } from '@/lib/position-freshness';
import { isAlwaysPrivateKey, isScoredInstrument, summarizeHitRate, tickerIlikeFilter } from '@/lib/instruments';
import { collapseThemePositions, collapseThemeRows } from '../positions/theme-keys';
import {
  attachSupports,
  positionRecords,
  pruneSupports,
  splitProfileBlob,
  supportsForSubject,
  type SupportEntry,
} from '../synthesis/supports';

export interface PositionEntry {
  stance: 'bullish' | 'bearish' | 'neutral' | 'cautious';
  since: string;           // ISO date — when this stance was first taken; never changes on confirmation
  last_mentioned?: string; // ISO date — last time a tweet confirmed or updated this position
  mentions?: number;       // mechanical running count of raw-text mentions (cashtag/name), watermarked off last_mentioned so re-scans don't double-count. Frequency signal, distinct from conviction (strength)
  conviction?: number;     // 1–5; the model's judged strength of the view (NOT a mention counter)
  conviction_mentions?: number; // the `mentions` value when conviction was last judged; conviction is only re-judged after CONVICTION_RECHECK_MENTIONS new mentions (or on a flip)
  note?: string;
  target_price?: number;
  entry_price?: number;         // price at entry — first tradable price at/after the opening call (fetchPriceAtOrAfter), not a live quote
  entry_at?: string;            // ISO timestamp of the opening-call post the entry was priced off (the signal instant)
  entry_tweet_id?: string;      // twitter_id of that opening-call post, when known (set by backfill; forward path may leave null)
  aliases?: string[];      // common/full names (e.g. ["BlackBerry"] for BB) — used to
                           // detect raw-text mentions (incl. retweets) for staleness
  asset_class?: 'equity' | 'crypto' | 'sector'; // equity/crypto = tradeable single
                           // name; sector = theme/concept ("AI", "biotech")
}

export interface CallOutcome {
  source_id: string;
  ticker: string;
  stance: PositionEntry['stance'];
  entry_price: number | null;
  entry_date: string | null;
  exit_price: number | null;
  return_pct: number | null;
  outcome: 'win' | 'loss' | 'flat' | 'unscored';
  close_reason: 'flip' | 'dropped' | 'stale';
  // Reaction flag + benchmark-relative return (migration 090). See prices.ts.
  pre_move_pct?: number | null;
  pre_move_z?: number | null;
  is_reaction?: boolean | null;
  benchmark_return_pct?: number | null;
  alpha_pct?: number | null;
}

// Append-only: records the outcome of a call at the moment it closes (stance
// flip, drop, or stale-out). Best-effort — a logging failure must never break
// profile synthesis, so callers swallow errors.
export async function recordCallOutcomes(rows: CallOutcome[]): Promise<void> {
  if (rows.length === 0) return;
  const supabase = getSupabase();
  const { error } = await supabase.from('source_call_outcomes').insert(rows);
  if (error) throw error;
}

export interface SourceHitRate {
  source_id: string;
  total: number;
  scored: number;
  wins: number;
  losses: number;
  avg_return_pct: number | null;
}

// Aggregate closed-call hit rate for a source. Only directional calls
// (outcome win/loss) count toward the rate; 'unscored'/'flat' are excluded
// from wins/losses but still inform avg return where a return exists.
export async function getSourceHitRate(sourceId: string): Promise<SourceHitRate> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('source_call_outcomes')
    .select('ticker, outcome, return_pct, entry_date')
    .eq('source_id', sourceId);
  if (error || !data) return { source_id: sourceId, total: 0, scored: 0, wins: 0, losses: 0, avg_return_pct: null };

  const folded = summarizeHitRate(data as { ticker: string; outcome: string; return_pct: number | null; entry_date: string | null }[]);
  return { source_id: sourceId, ...folded };
}

// Per-ticker hit rate for many sources at once. One query scoped to the given
// ticker + source ids, aggregated per source. Used by the asset page to show
// each source's track record *on this specific asset* (vs. their overall rate).
export async function getSourceHitRatesForTicker(
  sourceIds: string[],
  ticker: string,
): Promise<Map<string, SourceHitRate>> {
  const out = new Map<string, SourceHitRate>();
  if (sourceIds.length === 0) return out;
  // A still-private symbol has no per-ticker track record. Listed names are
  // filtered per call, because only pre-listing entries are unscored.
  if (isAlwaysPrivateKey(ticker)) return out;
  const filter = tickerIlikeFilter(ticker);
  if (!filter) return out;
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('source_call_outcomes')
    .select('source_id, ticker, outcome, return_pct, entry_date')
    .in('source_id', sourceIds)
    .or(filter);
  if (error || !data) return out;

  type Acc = { total: number; wins: number; losses: number; retSum: number; retCount: number };
  const acc = new Map<string, Acc>();
  for (const r of data as { source_id: string; ticker?: string; outcome: string; return_pct: number | null; entry_date?: string | null }[]) {
    if (!isScoredInstrument(r.ticker || ticker, r.entry_date)) continue;
    const a = acc.get(r.source_id) || { total: 0, wins: 0, losses: 0, retSum: 0, retCount: 0 };
    a.total += 1;
    if (r.outcome === 'win') a.wins += 1;
    else if (r.outcome === 'loss') a.losses += 1;
    if (r.return_pct != null) {
      a.retSum += Number(r.return_pct);
      a.retCount += 1;
    }
    acc.set(r.source_id, a);
  }
  for (const [sourceId, a] of acc) {
    out.set(sourceId, {
      source_id: sourceId,
      total: a.total,
      scored: a.wins + a.losses,
      wins: a.wins,
      losses: a.losses,
      avg_return_pct: a.retCount > 0 ? a.retSum / a.retCount : null,
    });
  }
  return out;
}

export interface LeaderboardRow {
  source_id: string;
  handle: string;
  display_name: string | null;
  avatar_url: string | null;
  scored: number;
  wins: number;
  losses: number;
  win_rate: number; // 0..1
  avg_return_pct: number | null;
}

/**
 * Analyst track-record leaderboard: sources ranked by closed-call win rate, gated
 * by a minimum number of SCORED (win/loss) calls so a lucky 2-for-2 can't top it.
 * Ranked by win rate, then sample size, then average return. Public share-bait + SEO.
 */
export async function getAnalystLeaderboard(minScored = 5): Promise<LeaderboardRow[]> {
  const supabase = getSupabase();
  const { data: outcomes, error } = await supabase
    .from('source_call_outcomes')
    .select('source_id, ticker, outcome, return_pct, entry_date');
  if (error || !outcomes) return [];

  const acc = new Map<string, { wins: number; losses: number; retSum: number; retCount: number }>();
  for (const r of outcomes as { source_id: string; ticker?: string; outcome: string; return_pct: number | null; entry_date?: string | null }[]) {
    if (r.ticker != null && !isScoredInstrument(r.ticker, r.entry_date)) continue;
    const a = acc.get(r.source_id) || { wins: 0, losses: 0, retSum: 0, retCount: 0 };
    if (r.outcome === 'win') a.wins += 1;
    else if (r.outcome === 'loss') a.losses += 1;
    if (r.return_pct != null) { a.retSum += Number(r.return_pct); a.retCount += 1; }
    acc.set(r.source_id, a);
  }

  const qualifying = [...acc.entries()]
    .map(([source_id, a]) => ({ source_id, ...a, scored: a.wins + a.losses }))
    .filter((x) => x.scored >= minScored);
  if (qualifying.length === 0) return [];

  const { data: srcs } = await supabase
    .from('sources')
    .select('id, handle_or_url, display_name, avatar_url')
    .in('id', qualifying.map((q) => q.source_id));
  const meta = new Map((srcs ?? []).map((s) => [s.id, s as { id: string; handle_or_url: string; display_name: string | null; avatar_url: string | null }]));

  const rows: LeaderboardRow[] = qualifying
    .map((q) => {
      const m = meta.get(q.source_id);
      return {
        source_id: q.source_id,
        handle: m?.handle_or_url ?? '',
        display_name: m?.display_name ?? null,
        avatar_url: m?.avatar_url ?? null,
        scored: q.scored,
        wins: q.wins,
        losses: q.losses,
        win_rate: q.scored > 0 ? q.wins / q.scored : 0,
        avg_return_pct: q.retCount > 0 ? q.retSum / q.retCount : null,
      };
    })
    .filter((r) => r.handle); // only rank sources we can actually link to

  rows.sort(
    (a, b) =>
      b.win_rate - a.win_rate ||
      b.scored - a.scored ||
      (b.avg_return_pct ?? -Infinity) - (a.avg_return_pct ?? -Infinity),
  );
  return rows;
}

export interface SourceAnalystProfile {
  id: string;
  source_id: string;
  summary: string | null;
  positions: Record<string, PositionEntry>;
  /**
   * Retweets this account boosted. Present on single-profile reads.
   * Not a position and not synced to source_positions.
   */
  supports?: SupportEntry[];
  last_updated: string;
  created_at: string;
}

export interface SourceProfileWithSource extends SourceAnalystProfile {
  source: {
    handle_or_url: string;
    display_name: string | null;
    avatar_url: string | null;
    type: string;
  };
}

export async function getSourceProfile(sourceId: string): Promise<SourceAnalystProfile | null> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('source_analyst_profiles')
    .select('*')
    .eq('source_id', sourceId)
    .single();

  if (error?.code === 'PGRST116') return null; // not found
  if (error) throw error;
  return withSupports(data as SourceAnalystProfile);
}

function withSupports<T extends SourceAnalystProfile>(row: T): T {
  const split = splitProfileBlob(row.positions);
  return {
    ...row,
    positions: split.positions as Record<string, PositionEntry>,
    supports: split.supports,
  };
}

async function readStoredSupports(sourceId: string): Promise<SupportEntry[]> {
  const supabase = getSupabase();
  const { data } = await supabase
    .from('source_analyst_profiles')
    .select('positions')
    .eq('source_id', sourceId)
    .maybeSingle();
  return splitProfileBlob(data?.positions).supports;
}

export async function upsertSourceProfile(
  sourceId: string,
  summary: string | null,
  positions: Record<string, PositionEntry>,
  supports?: SupportEntry[],
  opts?: { syncPositions?: boolean },
): Promise<void> {
  const supabase = getSupabase();
  const split = splitProfileBlob(positions);
  // Undefined keeps whatever is already stored, so a position-only writer
  // (trade echo) cannot wipe retweet supports. An explicit array replaces them.
  const finalSupports = supports !== undefined
    ? supports
    : split.supports.length
      ? split.supports
      : await readStoredSupports(sourceId);
  const clean = split.positions as Record<string, PositionEntry>;
  const { error } = await supabase
    .from('source_analyst_profiles')
    .upsert(
      {
        source_id: sourceId,
        summary,
        positions: attachSupports(clean, finalSupports),
        last_updated: new Date().toISOString(),
      },
      { onConflict: 'source_id' },
    );

  if (error) throw error;

  if (opts?.syncPositions === false) return;

  // Dual-write the normalized per-row table (source_positions). The blob above is
  // still the compatibility cache every existing reader uses; this table is the
  // queryable per-row store. Supports stay in the blob and are not rows.
  // Best-effort — a sync failure must never break the primary profile write or synthesis.
  try {
    await syncSourcePositions(sourceId, clean);
  } catch (err) {
    console.warn(
      `[source-positions] sync failed for ${sourceId}:`,
      err instanceof Error ? err.message : err,
    );
  }
}

/**
 * Write the positions JSON only. Does not set last_updated and does not insert
 * a row. Used for retweet supports so the 24h re-synth clock stays put.
 */
export async function updateProfileSupports(
  sourceId: string,
  positions: Record<string, unknown>,
): Promise<void> {
  const { error } = await getSupabase()
    .from('source_analyst_profiles')
    .update({ positions })
    .eq('source_id', sourceId);
  if (error) throw error;
}

// Mirror a source's positions map into the normalized source_positions table:
// upsert every current position as a row, delete rows for tickers no longer held.
async function syncSourcePositions(
  sourceId: string,
  positions: Record<string, PositionEntry>,
): Promise<void> {
  const supabase = getSupabase();
  const now = new Date().toISOString();
  const clean = positionRecords(positions);
  const tickers = Object.keys(clean);

  if (tickers.length > 0) {
    const rows = tickers.map((ticker) => {
      const p = clean[ticker];
      return {
        source_id: sourceId,
        ticker,
        stance: p.stance,
        since: p.since ?? null,
        last_mentioned: p.last_mentioned ?? null,
        mentions: p.mentions ?? 0,
        conviction: p.conviction ?? null,
        conviction_mentions: p.conviction_mentions ?? null,
        note: p.note ?? null,
        entry_price: p.entry_price ?? null,
        entry_at: p.entry_at ?? null,
        entry_tweet_id: p.entry_tweet_id ?? null,
        target_price: p.target_price ?? null,
        aliases: p.aliases ?? null,
        asset_class: p.asset_class ?? null,
        updated_at: now,
      };
    });
    const { error: upErr } = await supabase
      .from('source_positions')
      .upsert(rows, { onConflict: 'source_id,ticker' });
    if (upErr) throw upErr;
  }

  // Delete any rows for tickers this source no longer holds (dropped / stale-dropped).
  const { data: existingRows, error: selErr } = await supabase
    .from('source_positions')
    .select('ticker')
    .eq('source_id', sourceId);
  if (selErr) throw selErr;

  const current = new Set(tickers);
  const removed = (existingRows ?? []).map((r) => r.ticker).filter((t) => !current.has(t));
  if (removed.length > 0) {
    const { error: delErr } = await supabase
      .from('source_positions')
      .delete()
      .eq('source_id', sourceId)
      .in('ticker', removed);
    if (delErr) throw delErr;
  }
}

/**
 * Cross-source query (the payoff of normalization): every source currently holding
 * a position on a ticker, with stance/conviction/mentions. Powers "who's bullish on
 * $NVDA", the leaderboard, and portfolio rollups without scanning JSON blobs.
 */
export async function getPositionsForTicker(ticker: string): Promise<Array<{
  source_id: string;
  ticker: string;
  stance: string;
  conviction: number | null;
  mentions: number;
  last_mentioned: string | null;
}>> {
  const filter = tickerIlikeFilter(ticker);
  if (!filter) return [];
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('source_positions')
    .select('source_id, ticker, stance, conviction, mentions, since, last_mentioned')
    .or(filter)
    .order('conviction', { ascending: false, nullsFirst: false });
  if (error) throw error;
  return ((data ?? []) as Array<{ source_id: string; ticker: string; stance: string; conviction: number | null; mentions: number; since: string | null; last_mentioned: string | null }>)
    .filter((r) => isPositionActive(r));
}

export interface TickerStance {
  handle: string;
  display_name: string | null;
  stance: string;
  conviction: number | null;
  mentions: number;
  since: string | null;
  last_mentioned: string | null;
  mark_return_pct: number | null;
}

/**
 * Who holds a stance on a ticker, with handles resolved — the public "analyst
 * stance" block on /tickers/[ticker]. source_positions has no FK to sources,
 * so the handle lookup is a second query. Never throws (SEO page must render).
 */
export async function getTickerStances(ticker: string): Promise<TickerStance[]> {
  const filter = tickerIlikeFilter(ticker);
  if (!filter) return [];
  const supabase = getSupabase();
  const { data: rows, error } = await supabase
    .from('source_positions')
    .select('source_id, ticker, stance, conviction, mentions, since, last_mentioned, mark_return_pct, asset_class')
    .or(filter)
    .order('conviction', { ascending: false, nullsFirst: false });
  if (error || !rows?.length) {
    if (error) console.error('[source-analyst-profiles] getTickerStances failed:', error);
    return [];
  }
  const { data: sources } = await supabase
    .from('sources')
    .select('id, handle_or_url, display_name, is_reporter')
    .in('id', rows.map((r) => r.source_id));
  const byId = new Map((sources ?? []).map((s) => [s.id, s]));
  const live = collapseThemeRows(rows.filter((r) => isPositionActive(r)));
  return live.flatMap((r) => {
    const src = byId.get(r.source_id);
    // Past the expiry window this is history, not a live stance — even if the
    // source has not been re-synthesized (quiet accounts never drop rows).
    if (!isPositionActive(r)) return [];
    // Wire/news accounts report, they don't make calls: keep them off the stance board.
    if (src?.is_reporter) return [];
    // Non-Twitter sources store a URL here — no /sources/[handle] page to link.
    const handle = src?.handle_or_url?.replace(/^@/, '');
    if (!handle || handle.includes('/')) return [];
    return [{
      handle,
      display_name: src?.display_name ?? null,
      stance: r.stance,
      conviction: r.conviction,
      mentions: r.mentions ?? 0,
      since: r.since,
      last_mentioned: r.last_mentioned,
      mark_return_pct: isScoredInstrument(ticker, r.since) ? r.mark_return_pct : null,
    }];
  });
}

export interface TickerSupporter {
  handle: string;
  display_name: string | null;
  /** Original tweet's direction, when it was unambiguous. Not this account's position. */
  original_stance: 'bullish' | 'bearish' | null;
  original_author: string;
  retweeted_at: string;
}

/**
 * Accounts that recently retweeted a post about this subject.
 * Unscored: not a stance count, not a hit-rate input.
 *
 * Supports live inside each profile's positions JSON, so finding them means
 * reading every profile. That full read used to run on every /tickers/[ticker]
 * view (crawlers walk hundreds of tickers), and it was a large share of the
 * database egress that got the project restricted in Dec 2026. The scan now
 * runs at most once per SUPPORTERS_TTL_S per cache layer, and each view filters
 * the cached, compact index in memory.
 */
const SUPPORTERS_TTL_S = 1800;

interface SupportIndexRow {
  handle: string;
  display_name: string | null;
  supports: SupportEntry[];
}

async function loadSupportIndex(): Promise<SupportIndexRow[]> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('source_analyst_profiles')
    .select('positions, source:sources(handle_or_url, display_name)');
  if (error) {
    console.error('[source-analyst-profiles] getTickerSupporters failed:', error);
    throw error;
  }
  const out: SupportIndexRow[] = [];
  for (const row of data ?? []) {
    // Drop expired entries now so the cached index stays small (data-cache
    // entries cap at 2MB). supportsForSubject prunes again at read time.
    const supports = pruneSupports(splitProfileBlob(row.positions).supports);
    if (!supports.length) continue;
    const src = row.source as { handle_or_url?: string | null; display_name?: string | null } | null;
    const handle = src?.handle_or_url?.replace(/^@/, '');
    if (!handle || handle.includes('/')) continue;
    out.push({ handle, display_name: src?.display_name ?? null, supports });
  }
  return out;
}

const getSupportIndex = sharedCache('ticker-support-index-v1', SUPPORTERS_TTL_S, loadSupportIndex);

export async function getTickerSupporters(subject: string): Promise<TickerSupporter[]> {
  let index: SupportIndexRow[];
  try {
    index = await getSupportIndex();
  } catch {
    return [];
  }
  const out: TickerSupporter[] = [];
  for (const row of index) {
    const matched = supportsForSubject(row.supports, subject);
    if (!matched.length) continue;
    const latest = matched[0];
    out.push({
      handle: row.handle,
      display_name: row.display_name,
      original_stance: latest.original_stance ?? null,
      original_author: latest.original_author,
      retweeted_at: latest.retweeted_at,
    });
  }
  out.sort((a, b) => b.retweeted_at.localeCompare(a.retweeted_at) || a.handle.localeCompare(b.handle));
  return out.slice(0, 40);
}

// Returns Twitter sources that have stored tweets but no analyst profile yet,
// plus sources whose profile hasn't been re-analyzed in >48h.
// Used by collect-twitter to seed/refresh profiles in background after each poll cycle.
export async function getSourcesMissingOrStaleProfiles(): Promise<Array<{ id: string; handle_or_url: string }>> {
  const supabase = getSupabase();

  const staleThreshold = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();

  const { data: existing } = await supabase
    .from('source_analyst_profiles')
    .select('source_id, last_updated');

  const existingIds = new Set<string>();
  const staleIds = new Set<string>();
  for (const r of existing || []) {
    existingIds.add(r.source_id);
    if (r.last_updated < staleThreshold) staleIds.add(r.source_id);
  }

  // Distinct source_ids with any stored tweets, via RPC. A raw `.select('source_id')`
  // is capped at 1000 rows by PostgREST, so sources outside that arbitrary slice were
  // silently never seeded/refreshed. The RPC returns the full distinct set (one jsonb row).
  const { data: activeIds } = await supabase.rpc('content_active_source_ids');

  const targetIds = ((activeIds || []) as string[]).filter(
    (id) => !existingIds.has(id) || staleIds.has(id),
  );

  if (targetIds.length === 0) return [];

  const { data: sources } = await supabase
    .from('sources')
    .select('id, handle_or_url')
    .in('id', targetIds);

  return (sources || []).map((s: any) => ({ id: s.id, handle_or_url: s.handle_or_url }));
}

export async function getAllProfilesWithSources(): Promise<SourceProfileWithSource[]> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('source_analyst_profiles')
    .select(`
      *,
      source:sources(handle_or_url, display_name, avatar_url, type)
    `)
    .order('last_updated', { ascending: false });

  if (error) throw error;
  return ((data || []) as SourceProfileWithSource[]).map((row) => ({
    ...row,
    positions: collapseThemePositions(activePositions(row.positions)),
  }));
}

export async function getProfileByHandle(handle: string): Promise<SourceProfileWithSource | null> {
  const supabase = getSupabase();
  const cleanHandle = handle.toLowerCase().replace('@', '');

  const { data: source, error: sourceError } = await supabase
    .from('sources')
    .select('id')
    .eq('handle_or_url', cleanHandle)
    .single();

  if (sourceError?.code === 'PGRST116') return null;
  if (sourceError) throw sourceError;

  const { data, error } = await supabase
    .from('source_analyst_profiles')
    .select(`
      *,
      source:sources(handle_or_url, display_name, avatar_url, type)
    `)
    .eq('source_id', source.id)
    .single();

  if (error?.code === 'PGRST116') return null;
  if (error) throw error;
  const row = withSupports(data as SourceProfileWithSource);
  return { ...row, positions: collapseThemePositions(activePositions(row.positions)) };
}
