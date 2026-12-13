-- One-off cleanup after the Dec 2026 Supabase restriction
-- (exceed_db_size_quota + exceed_egress_quota).
--
-- Run by hand in the Supabase dashboard SQL editor, one step at a time. The
-- dashboard keeps working while the project's API is restricted. Nothing here
-- runs automatically. Read each step before running it.

-- ─── Step 1: see what is using the space (read-only) ───────────────────────
select relname as table,
       pg_size_pretty(pg_total_relation_size(relid)) as total,
       pg_size_pretty(pg_relation_size(relid))       as heap,
       n_live_tup as live_rows,
       n_dead_tup as dead_rows
from pg_stat_user_tables
order by pg_total_relation_size(relid) desc
limit 15;

select pg_size_pretty(pg_database_size(current_database())) as database_size;

-- How much of content_twitter is raw_data:
select count(*) as rows,
       pg_size_pretty(sum(pg_column_size(raw_data))::bigint) as raw_data_size,
       pg_size_pretty(sum(pg_column_size(content))::bigint)  as content_size
from content_twitter;

-- ─── Step 2: slim raw_data on existing rows ────────────────────────────────
-- Same allow-list as src/lib/twitter/slim-raw.ts. New rows are already slim
-- once that change is deployed. Tweet text, counts and flags in their own
-- columns are untouched.
create or replace function public.junto_slim_obj(o jsonb, keys text[])
returns jsonb language sql immutable as $$
  select case when jsonb_typeof(o) = 'object' then
    (select coalesce(jsonb_object_agg(k, o -> k), '{}'::jsonb)
       from unnest(keys) k
      where o ? k and o -> k <> 'null'::jsonb)
  end
$$;

create or replace function public.junto_slim_tweet(r jsonb, depth int default 0)
returns jsonb language plpgsql immutable as $$
declare
  out jsonb;
  author_keys text[] := array['id','userName','username','screen_name','screenName','handle',
                              'name','displayName','profilePicture','followers','followersCount','isBlueVerified'];
  nk text;
  mentions jsonb;
begin
  if jsonb_typeof(r) <> 'object' then return '{}'::jsonb; end if;
  if depth = 0 and jsonb_typeof(r -> 'type') = 'string' and r ->> 'type' <> 'tweet' then return r; end if;
  out := public.junto_slim_obj(r, array[
    'id','id_str','tweetId','tweet_id','text','full_text','fullText','createdAt','conversationId',
    'likeCount','retweetCount','replyCount','quoteCount','viewCount',
    'isRetweet','is_retweet','isReply','is_reply','isQuote','is_quote',
    'inReplyToId','inReplyToStatusId','in_reply_to_status_id','in_reply_to_status_id_str',
    'inReplyToUsername','lang','url']);
  if jsonb_typeof(r -> 'author') = 'object' then
    out := out || jsonb_build_object('author', public.junto_slim_obj(r -> 'author', author_keys));
  end if;
  if jsonb_typeof(r -> 'user') = 'object' then
    out := out || jsonb_build_object('user', public.junto_slim_obj(r -> 'user', author_keys));
  end if;
  if jsonb_typeof(r -> 'entities' -> 'user_mentions') = 'array'
     and jsonb_array_length(r -> 'entities' -> 'user_mentions') > 0 then
    select jsonb_agg(public.junto_slim_obj(m, array['screen_name','id_str'])) into mentions
      from jsonb_array_elements(r -> 'entities' -> 'user_mentions') m
     where jsonb_typeof(m) = 'object';
    if mentions is not null then
      out := out || jsonb_build_object('entities', jsonb_build_object('user_mentions', mentions));
    end if;
  end if;
  if depth < 2 then
    foreach nk in array array['quoted_tweet','quotedTweet','quoted_status','quotedStatus',
                              'retweeted_tweet','retweetedTweet','retweeted_status'] loop
      if jsonb_typeof(r -> nk) = 'string' then
        out := out || jsonb_build_object(nk, r -> nk);
      elsif jsonb_typeof(r -> nk) = 'object' then
        out := out || jsonb_build_object(nk, public.junto_slim_tweet(r -> nk, depth + 1));
      end if;
    end loop;
  end if;
  return out;
end
$$;

-- Run this repeatedly until it reports "UPDATE 0". Batches keep each run under
-- the editor's statement timeout.
update content_twitter
   set raw_data = public.junto_slim_tweet(raw_data)
 where id in (
   select id from content_twitter
    where pg_column_size(raw_data) > 1500
      and coalesce(raw_data ->> 'type', 'tweet') = 'tweet'
    limit 5000
 );

drop function public.junto_slim_tweet(jsonb, int);
drop function public.junto_slim_obj(jsonb, text[]);

-- ─── Step 3 (optional, a product choice): drop very old tweets ─────────────
-- The app reads at most 30 days of stored tweets for synthesis and roster
-- expansion. Older rows only show up in per-trader tweet history. Skip this
-- step to keep that history.
-- delete from content_twitter where posted_at < now() - interval '180 days';

-- ─── Step 4: give the space back ───────────────────────────────────────────
-- Updates and deletes leave dead rows; database size only drops after a full
-- vacuum. It locks the table while it runs, which is fine while the site is
-- down. Run it on its own, not inside a transaction.
-- vacuum full content_twitter;

-- Then re-run Step 1 and compare database_size with the org quota in the
-- restriction email.
