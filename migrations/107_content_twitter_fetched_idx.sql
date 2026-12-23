-- Freshness checks (health-check, content-watchdog) sort content_twitter by
-- fetched_at. Without an index each call read the whole table (~1GB), which
-- helped drain the Nano instance's disk IO budget and took the DB down on
-- Dec 22 2026. Applied manually via exec_sql on Dec 23.
create index if not exists idx_content_twitter_fetched on public.content_twitter (fetched_at desc);
