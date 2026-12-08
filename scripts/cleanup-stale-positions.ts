/**
 * One-time cleanup of open positions left behind by the read-path fixes:
 *   retweets     drop rows whose only evidence is a retweet; retarget entries
 *                that were anchored to a retweet but have a later original post
 *   prelisting   null entry/mark prices on open ANT/SPCX/CBRS calls dated before
 *                the listing, and mark those closed calls unscored
 *   themes       merge one source's duplicate theme spellings (#173 comparison key)
 *
 * Dry-run is the default. Nothing is written until --apply. Apply runs as one
 * Postgres transaction (a single DO block): it copies every affected row into
 * cleanup_backup_20261208_retweets, cleanup_backup_20261208_prelisting, and
 * cleanup_backup_20261208_themes, then edits. A failure rolls the backups and
 * the edits back together. Running it again is a no-op once the rows are clean.
 *
 *   npx tsx scripts/cleanup-stale-positions.ts
 *   npx tsx scripts/cleanup-stale-positions.ts --apply
 *
 * Reads SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY, or JUNTO_SUPABASE_URL +
 * JUNTO_SUPABASE_SERVICE_KEY. Loads .env.local when present.
 *
 * Restore (full undo), in a transaction:
 *
 *   begin;
 *   update source_analyst_profiles p
 *   set positions = b.row_data->'positions'
 *   from (
 *     select distinct on (source_id) source_id, row_data
 *     from (
 *       select source_id, row_data, backup_id from cleanup_backup_20261208_retweets where relation = 'source_analyst_profiles'
 *       union all
 *       select source_id, row_data, backup_id from cleanup_backup_20261208_prelisting where relation = 'source_analyst_profiles'
 *       union all
 *       select source_id, row_data, backup_id from cleanup_backup_20261208_themes where relation = 'source_analyst_profiles'
 *     ) s
 *     order by source_id, backup_id
 *   ) b
 *   where p.source_id = b.source_id;
 *
 *   delete from source_positions sp
 *   using (
 *     select source_id, ticker from cleanup_backup_20261208_retweets where relation = 'written_source_positions'
 *     union
 *     select source_id, ticker from cleanup_backup_20261208_prelisting where relation = 'written_source_positions'
 *     union
 *     select source_id, ticker from cleanup_backup_20261208_themes where relation = 'written_source_positions'
 *   ) w
 *   where sp.source_id = w.source_id and sp.ticker = w.ticker;
 *
 *   insert into source_positions
 *   select r.*
 *   from (
 *     select distinct on (source_id, ticker) row_data
 *     from (
 *       select source_id, ticker, row_data, backup_id from cleanup_backup_20261208_retweets where relation = 'source_positions'
 *       union all
 *       select source_id, ticker, row_data, backup_id from cleanup_backup_20261208_prelisting where relation = 'source_positions'
 *       union all
 *       select source_id, ticker, row_data, backup_id from cleanup_backup_20261208_themes where relation = 'source_positions'
 *     ) s
 *     order by source_id, ticker, backup_id
 *   ) b
 *   cross join lateral jsonb_populate_record(null::source_positions, b.row_data) as r
 *   on conflict (source_id, ticker) do update set
 *     stance = excluded.stance,
 *     since = excluded.since,
 *     last_mentioned = excluded.last_mentioned,
 *     mentions = excluded.mentions,
 *     conviction = excluded.conviction,
 *     conviction_mentions = excluded.conviction_mentions,
 *     note = excluded.note,
 *     entry_price = excluded.entry_price,
 *     entry_at = excluded.entry_at,
 *     entry_tweet_id = excluded.entry_tweet_id,
 *     target_price = excluded.target_price,
 *     aliases = excluded.aliases,
 *     asset_class = excluded.asset_class,
 *     mark_price = excluded.mark_price,
 *     mark_return_pct = excluded.mark_return_pct,
 *     benchmark_return_pct = excluded.benchmark_return_pct,
 *     mark_alpha_pct = excluded.mark_alpha_pct,
 *     pre_move_pct = excluded.pre_move_pct,
 *     pre_move_z = excluded.pre_move_z,
 *     is_reaction = excluded.is_reaction,
 *     marked_at = excluded.marked_at,
 *     updated_at = excluded.updated_at;
 *
 *   update source_call_outcomes o
 *   set outcome = b.row_data->>'outcome',
 *       return_pct = (b.row_data->>'return_pct')::numeric,
 *       entry_price = (b.row_data->>'entry_price')::numeric,
 *       exit_price = (b.row_data->>'exit_price')::numeric,
 *       alpha_pct = (b.row_data->>'alpha_pct')::numeric,
 *       benchmark_return_pct = (b.row_data->>'benchmark_return_pct')::numeric,
 *       pre_move_pct = (b.row_data->>'pre_move_pct')::numeric,
 *       pre_move_z = (b.row_data->>'pre_move_z')::numeric,
 *       is_reaction = case
 *         when b.row_data->'is_reaction' is null or b.row_data->'is_reaction' = 'null'::jsonb then null
 *         else (b.row_data->>'is_reaction')::boolean
 *       end
 *   from (
 *     select distinct on ((row_data->>'id')) row_data
 *     from cleanup_backup_20261208_prelisting
 *     where relation = 'source_call_outcomes'
 *     order by (row_data->>'id'), backup_id
 *   ) b
 *   where o.id = (b.row_data->>'id')::uuid;
 *   commit;
 */
import { config as loadEnv } from 'dotenv';
loadEnv({ path: '.env.local' });

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  buildCleanupSql,
  formatCleanupReport,
  parseCleanupArgs,
  planStaleCleanup,
  type CleanupTweet,
  type ClosedCall,
  type ProfilePositions,
  type RawPosition,
} from '../src/lib/cleanup/stale-positions';

const URL = process.env.SUPABASE_URL || process.env.JUNTO_SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.JUNTO_SUPABASE_SERVICE_KEY;

const POSITION_COLUMNS = [
  'source_id', 'ticker', 'stance', 'since', 'last_mentioned', 'mentions', 'conviction',
  'conviction_mentions', 'note', 'entry_price', 'entry_at', 'entry_tweet_id', 'target_price',
  'aliases', 'asset_class', 'updated_at', 'created_at', 'mark_price', 'mark_return_pct',
  'benchmark_return_pct', 'mark_alpha_pct', 'pre_move_pct', 'pre_move_z', 'is_reaction', 'marked_at',
].join(', ');

type PageResult<T> = { data: T[] | null; error: { message: string } | null };

async function pages<T>(load: (from: number, to: number) => PromiseLike<PageResult<T>>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await load(from, from + 999);
    if (error) throw new Error(error.message);
    const rows = data ?? [];
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}

async function loadTweets(sb: SupabaseClient, sourceIds: string[]): Promise<CleanupTweet[]> {
  const out: CleanupTweet[] = [];
  for (let i = 0; i < sourceIds.length; i += 80) {
    const chunk = sourceIds.slice(i, i + 80);
    const rows = await pages<CleanupTweet>((from, to) => sb
      .from('content_twitter')
      .select('source_id, twitter_id, content, posted_at, is_retweet, raw_data')
      .in('source_id', chunk)
      .order('source_id', { ascending: true })
      .order('twitter_id', { ascending: true })
      .range(from, to));
    out.push(...rows);
    console.log(`  tweets ${out.length} (sources ${Math.min(i + chunk.length, sourceIds.length)}/${sourceIds.length})`);
  }
  return out;
}

async function main() {
  const { apply } = parseCleanupArgs(process.argv);
  if (!URL || !KEY) {
    console.error('Missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY (or JUNTO_SUPABASE_URL / JUNTO_SUPABASE_SERVICE_KEY).');
    process.exit(1);
  }
  const sb = createClient(URL, KEY, { auth: { autoRefreshToken: false, persistSession: false } });
  console.log(`[cleanup-stale-positions] mode=${apply ? 'APPLY' : 'DRY-RUN'}`);

  const tableRows = await pages<RawPosition>((from, to) => sb
    .from('source_positions')
    .select(POSITION_COLUMNS)
    .order('source_id', { ascending: true })
    .order('ticker', { ascending: true })
    .range(from, to));
  const profiles = await pages<ProfilePositions>((from, to) => sb
    .from('source_analyst_profiles')
    .select('source_id, positions, last_updated')
    .order('source_id', { ascending: true })
    .range(from, to));
  const outcomes = await pages<ClosedCall>((from, to) => sb
    .from('source_call_outcomes')
    .select('id, source_id, ticker, stance, outcome, entry_date, exit_date, close_reason, entry_price, exit_price, return_pct, alpha_pct, benchmark_return_pct, pre_move_pct, pre_move_z, is_reaction')
    .order('id', { ascending: true })
    .range(from, to));

  const sourceIds = [...new Set([
    ...tableRows.map((row) => row.source_id),
    ...profiles.map((row) => row.source_id),
  ])];
  console.log(`  positions ${tableRows.length}, profiles ${profiles.length}, outcomes ${outcomes.length}, sources ${sourceIds.length}`);
  const tweets = await loadTweets(sb, sourceIds);
  const plan = planStaleCleanup({ tableRows, profiles, tweets, outcomes });

  const handleIds = [...new Set([
    ...plan.retweetDrops.map((row) => row.source_id),
    ...plan.retweetReanchors.map((row) => row.source_id),
    ...plan.closedLogs.map((row) => row.source_id),
    ...plan.prelistingOpens.map((row) => row.source_id),
    ...plan.prelistingClosed.map((row) => row.source_id),
    ...plan.themeMerges.map((row) => row.source_id),
    ...plan.needsReview.map((row) => row.source_id),
    ...plan.reanchorSkipped.map((row) => row.source_id),
  ])];
  const handles = new Map<string, string>();
  for (let i = 0; i < handleIds.length; i += 80) {
    const chunk = handleIds.slice(i, i + 80);
    const { data, error } = await sb.from('sources').select('id, handle_or_url').in('id', chunk);
    if (error) throw new Error(error.message);
    for (const source of data ?? []) handles.set(source.id, source.handle_or_url);
  }

  console.log(formatCleanupReport(plan, { apply, handles }));
  const sql = buildCleanupSql(plan);
  if (!apply) {
    console.log('\nDRY RUN — no rows written.');
    console.log('Apply: npx tsx scripts/cleanup-stale-positions.ts --apply');
    console.log('On apply, affected rows are copied first into cleanup_backup_20261208_retweets, cleanup_backup_20261208_prelisting, and cleanup_backup_20261208_themes.');
    return;
  }
  if (!sql) {
    console.log('\nNothing to write.');
    return;
  }
  const startedAt = new Date().toISOString();
  console.log(`\nApplying ${sql.length} bytes in one transaction...`);
  const { error } = await sb.rpc('exec_sql', { sql });
  if (error) throw new Error(error.message);
  const skipped = await sb
    .from('cleanup_backup_20261208_retweets')
    .select('source_id, row_data')
    .eq('relation', 'skipped_profile')
    .gte('backed_up_at', startedAt);
  if (skipped.error) {
    console.warn(`Applied, but could not read skipped profiles: ${skipped.error.message}`);
  } else {
    const rows = skipped.data ?? [];
    console.log(`skipped profiles (changed since read): ${rows.length}`);
    for (const row of rows.slice(0, 20)) {
      console.log(`  ${row.source_id} last_updated no longer matches`);
    }
  }
  console.log('APPLIED. Restore from cleanup_backup_20261208_retweets, cleanup_backup_20261208_prelisting, and cleanup_backup_20261208_themes (see the script header).');
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
