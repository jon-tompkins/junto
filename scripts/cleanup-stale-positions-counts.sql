-- Read-only counts for scripts/cleanup-stale-positions.ts.
-- SELECT only. No writes, no temp tables. Paste into the Supabase SQL editor.
--
-- a. A drop needs retweet evidence and no same-direction own post on or after
--    since. Bullish words are bullish|buying|bought|added|adding|breakout|long.
--    Bearish words are bearish|shorting|selling|sold|downside|short. A question,
--    or both sides at once, is not directional. A non-empty note that does not
--    start with 'RT @' is needs_review instead of a drop. A same-direction post
--    from before since does not move the entry (left_unchanged).
-- b. Pre-listing dates are ANT 2026-11-19, SPCX 2026-06-12, CBRS 2026-05-14.
-- c. Theme groups use comparisonKey in src/lib/positions/theme-keys.ts.
--    On the read taken with this file: 22 groups, 44 rows, 22 duplicates removed.

with listing(symbol, listed) as (
  values ('ANT', date '2026-11-19'), ('SPCX', date '2026-06-12'), ('CBRS', date '2026-05-14')
),
pos as (
  select
    sp.source_id,
    sp.ticker,
    upper(regexp_replace(sp.ticker, '^\$+', '')) as sym,
    sp.stance,
    sp.since,
    sp.entry_at,
    sp.entry_tweet_id,
    coalesce(sp.aliases, '[]'::jsonb) as aliases,
    (
      nullif(btrim(coalesce(sp.note, '')), '') is not null
      and sp.note !~ '^RT @'
    ) as has_thesis
  from source_positions sp
  where sp.stance in ('bullish', 'bearish')
    and btrim(sp.ticker) !~ '^_'
),
tw as (
  select
    ct.source_id,
    ct.twitter_id,
    ct.content,
    ct.posted_at,
    (
      coalesce(ct.is_retweet, false)
      or ct.content like 'RT @%'
      or lower(coalesce(ct.raw_data->>'isRetweet', ct.raw_data->>'is_retweet', '')) in ('true', '1')
      or coalesce(ct.raw_data#>>'{retweeted_tweet,text}', ct.raw_data#>>'{retweetedTweet,text}', '') <> ''
    ) as is_rt
  from content_twitter ct
  where ct.source_id in (select distinct source_id from pos)
),
hits as (
  select
    p.source_id,
    p.ticker,
    p.has_thesis,
    bool_or(
      not t.is_rt
      and t.content !~ '\?'
      and (p.since is null or t.posted_at >= p.since::timestamptz)
      and (
        case
          when p.stance = 'bullish' then
            (
              t.content ~* '(^|[^A-Za-z0-9])(bullish|buying|bought|added|adding|breakout)([^A-Za-z0-9]|$)'
              or (
                t.content ~* '(^|[^A-Za-z0-9])long([^A-Za-z0-9]|$)'
                and t.content !~* '(^|[^A-Za-z0-9])long[[:space:]]+(term|time|way|ago)([^A-Za-z0-9]|$)'
              )
            )
            and not (
              t.content ~* '(^|[^A-Za-z0-9])(bearish|shorting|selling|sold|downside)([^A-Za-z0-9]|$)'
              or (
                t.content ~* '(^|[^A-Za-z0-9])short([^A-Za-z0-9]|$)'
                and t.content !~* '(^|[^A-Za-z0-9])short[[:space:]]+(term|time)([^A-Za-z0-9]|$)'
              )
            )
          else
            (
              t.content ~* '(^|[^A-Za-z0-9])(bearish|shorting|selling|sold|downside)([^A-Za-z0-9]|$)'
              or (
                t.content ~* '(^|[^A-Za-z0-9])short([^A-Za-z0-9]|$)'
                and t.content !~* '(^|[^A-Za-z0-9])short[[:space:]]+(term|time)([^A-Za-z0-9]|$)'
              )
            )
            and not (
              t.content ~* '(^|[^A-Za-z0-9])(bullish|buying|bought|added|adding|breakout)([^A-Za-z0-9]|$)'
              or (
                t.content ~* '(^|[^A-Za-z0-9])long([^A-Za-z0-9]|$)'
                and t.content !~* '(^|[^A-Za-z0-9])long[[:space:]]+(term|time|way|ago)([^A-Za-z0-9]|$)'
              )
            )
        end
      )
      and (
        t.content ~* ('\$' || replace(p.sym, '.', E'\\.') || '([^A-Za-z0-9]|$)')
        or (
          char_length(p.sym) >= 4
          and t.content ~* ('(^|[^A-Za-z0-9])' || replace(p.sym, '.', E'\\.') || '([^A-Za-z0-9]|$)')
        )
        or exists (
          select 1
          from jsonb_array_elements_text(p.aliases) alias
          where char_length(alias) >= 4
            and t.content ~* ('(^|[^A-Za-z0-9])' || replace(alias, '.', E'\\.') || '([^A-Za-z0-9]|$)')
        )
      )
    ) as in_run,
    bool_or(
      not t.is_rt
      and t.content !~ '\?'
      and (
        case
          when p.stance = 'bullish' then t.content ~* '(^|[^A-Za-z0-9])(bullish|buying|bought|added|adding|breakout|long)([^A-Za-z0-9]|$)'
          else t.content ~* '(^|[^A-Za-z0-9])(bearish|shorting|selling|sold|downside|short)([^A-Za-z0-9]|$)'
        end
      )
      and (
        t.content ~* ('\$' || replace(p.sym, '.', E'\\.') || '([^A-Za-z0-9]|$)')
        or (
          char_length(p.sym) >= 4
          and t.content ~* ('(^|[^A-Za-z0-9])' || replace(p.sym, '.', E'\\.') || '([^A-Za-z0-9]|$)')
        )
      )
    ) as any_dir,
    bool_or(
      t.is_rt
      and (
        t.content ~* ('\$' || replace(p.sym, '.', E'\\.') || '([^A-Za-z0-9]|$)')
        or (
          char_length(p.sym) >= 4
          and t.content ~* ('(^|[^A-Za-z0-9])' || replace(p.sym, '.', E'\\.') || '([^A-Za-z0-9]|$)')
        )
        or exists (
          select 1
          from jsonb_array_elements_text(p.aliases) alias
          where char_length(alias) >= 4
            and t.content ~* ('(^|[^A-Za-z0-9])' || replace(alias, '.', E'\\.') || '([^A-Za-z0-9]|$)')
        )
      )
    ) as rt_mention,
    bool_or(t.is_rt and t.twitter_id = p.entry_tweet_id) as entry_tweet_is_rt,
    bool_or(
      t.is_rt
      and p.entry_at is not null
      and abs(extract(epoch from (t.posted_at - p.entry_at))) < 2
    ) as entry_at_is_rt
  from pos p
  left join tw t on t.source_id = p.source_id
  group by p.source_id, p.ticker, p.has_thesis
),
classified as (
  select
    *,
    (
      coalesce(entry_tweet_is_rt, false)
      or coalesce(entry_at_is_rt, false)
    ) as anchored,
    (
      coalesce(rt_mention, false)
      or coalesce(entry_tweet_is_rt, false)
      or coalesce(entry_at_is_rt, false)
    ) as retweet_evidence
  from hits
),
retweets as (
  select
    count(*) filter (
      where not coalesce(in_run, false)
        and retweet_evidence
        and not (coalesce(any_dir, false) and anchored)
        and not has_thesis
    ) as drops,
    count(*) filter (
      where not coalesce(in_run, false)
        and retweet_evidence
        and not (coalesce(any_dir, false) and anchored)
        and has_thesis
    ) as needs_review,
    count(*) filter (where coalesce(in_run, false) and anchored) as reanchors,
    count(*) filter (
      where not coalesce(in_run, false) and coalesce(any_dir, false) and anchored
    ) as left_unchanged,
    (select count(*) from source_positions) as positions
  from classified
),
prelisting as (
  select
    count(*) filter (where kind = 'open') as open_cleared,
    count(*) filter (where kind = 'closed') as closed_unscored,
    count(*) filter (where kind = 'open' and symbol = 'ANT') as open_ant,
    count(*) filter (where kind = 'closed' and symbol = 'ANT') as closed_ant,
    count(*) filter (where kind = 'closed' and symbol = 'SPCX') as closed_spcx
  from (
    select 'open' as kind, l.symbol
    from source_positions sp
    join listing l on l.symbol = upper(regexp_replace(sp.ticker, '^\$+', ''))
    where coalesce(sp.since, sp.entry_at::date) < l.listed
      and (
        sp.entry_price is not null or sp.mark_price is not null or sp.mark_return_pct is not null
        or sp.benchmark_return_pct is not null or sp.mark_alpha_pct is not null
        or sp.pre_move_pct is not null or sp.pre_move_z is not null
      )
    union all
    select 'closed', l.symbol
    from source_call_outcomes o
    join listing l on l.symbol = upper(regexp_replace(o.ticker, '^\$+', ''))
    where o.entry_date::date < l.listed
      and not (
        coalesce(o.outcome, '') = 'unscored'
        and o.entry_price is null and o.exit_price is null and o.return_pct is null
        and o.alpha_pct is null and o.benchmark_return_pct is null
        and o.pre_move_pct is null and o.pre_move_z is null and o.is_reaction is null
      )
  ) rows
)
select
  r.positions,
  r.drops,
  r.reanchors,
  r.left_unchanged,
  r.needs_review,
  p.open_cleared,
  p.open_ant,
  p.closed_unscored,
  p.closed_ant,
  p.closed_spcx
from retweets r
cross join prelisting p;
