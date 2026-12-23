-- 108: cut the disk IO / temp-file cost of three read RPCs. Results are unchanged.
-- Follow-up to the Dec 22 2026 outage (Nano disk IO budget drained).
--
-- 1. content_active_source_ids(): was `select distinct source_id from content_twitter`,
--    an index walk over all ~310k rows plus ~80k heap visits (51.8k buffers, 120ms
--    warm, seconds cold) on every collect-twitter poll. content_twitter.source_id is
--    a foreign key to sources(id), so the same set is "sources that have a tweet":
--    one index probe per source (1.2k buffers, 4ms).
-- 2. last_tweet_by_sources(): grouped every tweet of the listed sources to get
--    max(posted_at) (33k buffers, 800ms for 150 sources). One probe per source on
--    idx_content_twitter_source_posted instead.
-- 3. public_pulse_summary(): same lists and KPIs; the p / o CTEs now carry only the
--    columns that are read. Expiry rule is unchanged: src/lib/position-freshness.ts
--    POSITION_EXPIRY_DAYS (position-freshness.test.ts checks this file).

create or replace function content_active_source_ids()
returns jsonb
language sql
stable
as $func$
  select coalesce(jsonb_agg(s.id), '[]'::jsonb)
  from sources s
  where exists (select 1 from content_twitter c where c.source_id = s.id);
$func$;

create or replace function last_tweet_by_sources(source_ids text[])
returns jsonb
language sql
stable
as $func$
  select coalesce(jsonb_object_agg(sid::text, last_at), '{}'::jsonb)
  from (
    select u.sid,
           (select c.posted_at from content_twitter c
             where c.source_id = u.sid and c.posted_at is not null
             order by c.posted_at desc limit 1) as last_at
    from (select distinct x::uuid as sid from unnest(source_ids) x) u
  ) t
  where last_at is not null;
$func$;

create or replace function public_pulse_summary(window_days int default 1, asset text default null, exclude_handles text[] default '{}')
returns jsonb
language sql
stable
as $func$
  with src as (
    select id, handle_or_url as handle, display_name
    from sources
    where type = 'twitter' and lower(handle_or_url) <> all (select lower(x) from unnest(exclude_handles) x)
  ),
  p as (
    -- Only the columns the lists below read. sp.* dragged note/aliases/entry
    -- fields through every pass over this CTE, and on a small instance the
    -- materialized rows overflowed work_mem into temp files (~3.4MB a call).
    select sp.source_id, sp.ticker, sp.asset_class, sp.stance, sp.conviction,
           left(coalesce(sp.note, ''), 160) as note, sp.since, sp.last_mentioned, sp.created_at,
           sp.mark_return_pct, sp.mark_alpha_pct, sp.marked_at, sp.is_reaction,
           s.handle, s.display_name
    from source_positions sp
    join src s on s.id = sp.source_id
    where sp.ticker ~ '^[A-Za-z0-9.\-]{1,8}$' and (asset is null or sp.asset_class = asset)
      -- src/lib/position-freshness.ts POSITION_EXPIRY_DAYS. last_mentioned, else since.
      -- Expired when that date is missing or age >= POSITION_EXPIRY_DAYS (age < N is active).
      and (case when sp.last_mentioned is not null then sp.last_mentioned else sp.since end) > ((timezone('utc', now()))::date - 60)
  ),
  -- Accounts still posting (a tweet in the last 21 days). Probed once per source
  -- here instead of once per open position in best_open / worst_open.
  posting as (
    select s.id from src s
    where exists (select 1 from content_twitter ct where ct.source_id = s.id and ct.posted_at >= now() - interval '21 days')
  ),
  win as (
    select * from p where last_mentioned >= (current_date - (window_days - 1))
  ),
  o as (
    select so.ticker, so.stance, so.outcome, so.return_pct, so.alpha_pct, so.exit_date, so.is_reaction, s.handle
    from source_call_outcomes so
    join src s on s.id = so.source_id
    -- Closed calls are not expiry-filtered. Asset class still comes from any
    -- stored open row, including ones past POSITION_EXPIRY_DAYS.
    where (asset is null or exists (
      select 1 from source_positions sp2
      where sp2.ticker = so.ticker and sp2.asset_class = asset
    ))
  )
  select jsonb_build_object(
    'generated_at', now(),
    'window_days', window_days,
    'kpis', jsonb_build_object(
      'tracked_sources', (select count(distinct source_id) from p),
      'open_positions', (select count(*) from p),
      'tickers', (select count(distinct ticker) from p),
      'active_in_window', (select count(*) from win),
      'new_in_window', (select count(*) from p where since >= (current_date - (window_days - 1))),
      'scored_calls', (select count(*) from o where outcome in ('win','loss')),
      'hit_rate', (select round(100.0 * count(*) filter (where outcome = 'win') / nullif(count(*), 0), 1) from o where outcome in ('win','loss'))
    ),
    'hot', coalesce((
      select jsonb_agg(t order by (t->>'sources')::int desc, (t->>'avg_conviction')::numeric desc nulls last)
      from (
        select jsonb_build_object(
          'ticker', ticker, 'asset_class', max(asset_class),
          'sources', count(distinct source_id),
          'bullish', count(*) filter (where stance = 'bullish'),
          'bearish', count(*) filter (where stance in ('bearish','cautious')),
          'neutral', count(*) filter (where stance = 'neutral'),
          'avg_conviction', round(avg(conviction)::numeric, 1)
        ) t
        from win group by ticker
        order by count(distinct source_id) desc, avg(conviction) desc nulls last
        limit 12
      ) x
    ), '[]'::jsonb),
    'consensus', coalesce((
      select jsonb_agg(t order by (t->>'sources')::int desc)
      from (
        select jsonb_build_object(
          'ticker', ticker, 'asset_class', max(asset_class),
          'sources', count(distinct source_id),
          'bullish', count(*) filter (where stance = 'bullish'),
          'bearish', count(*) filter (where stance in ('bearish','cautious')),
          'neutral', count(*) filter (where stance = 'neutral')
        ) t
        from p group by ticker
        having count(distinct source_id) >= 4
        order by count(distinct source_id) desc
        limit 60
      ) x
    ), '[]'::jsonb),
    'new_calls', coalesce((
      select jsonb_agg(t)
      from (
        select jsonb_build_object(
          'handle', handle, 'display_name', display_name, 'ticker', ticker, 'stance', stance,
          'conviction', conviction, 'note', note, 'since', since
        ) t
        from p
        where stance in ('bullish','bearish') and since >= (current_date - (window_days - 1))
        order by since desc, conviction desc nulls last, created_at desc
        limit 12
      ) x
    ), '[]'::jsonb),
    'best_open', coalesce((
      select jsonb_agg(t)
      from (
        select jsonb_build_object('handle', handle, 'ticker', ticker, 'stance', stance,
          'return_pct', round(mark_return_pct::numeric, 1), 'alpha_pct', round(mark_alpha_pct::numeric, 1)) t
        from p
        where mark_return_pct is not null and marked_at >= now() - interval '3 days' and coalesce(is_reaction, false) = false
          and stance in ('bullish','bearish')
          -- live calls only: restated in the last 30 days by an account that is still posting
          and last_mentioned >= current_date - 30
          and source_id in (select id from posting)
        order by mark_return_pct desc limit 6
      ) x
    ), '[]'::jsonb),
    'worst_open', coalesce((
      select jsonb_agg(t)
      from (
        select jsonb_build_object('handle', handle, 'ticker', ticker, 'stance', stance,
          'return_pct', round(mark_return_pct::numeric, 1), 'alpha_pct', round(mark_alpha_pct::numeric, 1)) t
        from p
        where mark_return_pct is not null and marked_at >= now() - interval '3 days' and coalesce(is_reaction, false) = false
          and stance in ('bullish','bearish')
          -- live calls only: restated in the last 30 days by an account that is still posting
          and last_mentioned >= current_date - 30
          and source_id in (select id from posting)
        order by mark_return_pct asc limit 6
      ) x
    ), '[]'::jsonb),
    'recent_closed', coalesce((
      select jsonb_agg(t)
      from (
        select jsonb_build_object('handle', handle, 'ticker', ticker, 'stance', stance, 'outcome', outcome,
          'return_pct', round(return_pct::numeric, 1), 'alpha_pct', round(alpha_pct::numeric, 1), 'closed', exit_date) t
        from o
        where outcome in ('win','loss') and exit_date >= now() - interval '14 days' and coalesce(is_reaction, false) = false
        order by abs(coalesce(alpha_pct, return_pct)) desc limit 8
      ) x
    ), '[]'::jsonb)
  );
$func$;
