-- Daily price-only trend phase for every tracked name + market/sector/industry ETFs.
-- Written by /api/cron/technicals; read by ticker pages and /sectors.
create table if not exists ticker_technicals (
  ticker text primary key,
  kind text not null default 'name',            -- market | sector | industry | name
  phase text not null,                          -- breaking_out | running | topping | crabbing | rolling_over | dropping | bottoming
  prev_phase text,
  phase_since date,
  score numeric,
  as_of date not null,
  metrics jsonb not null default '{}'::jsonb,
  sector text,
  industry text,
  sector_etf text,
  industry_etf text,
  profile_checked_at timestamptz,
  bar_source text,
  updated_at timestamptz not null default now()
);
create index if not exists ticker_technicals_phase_idx on ticker_technicals (phase);
create index if not exists ticker_technicals_sector_etf_idx on ticker_technicals (sector_etf);

create table if not exists ticker_phase_changes (
  id bigserial primary key,
  ticker text not null,
  from_phase text,
  to_phase text not null,
  as_of date not null,
  created_at timestamptz not null default now(),
  unique (ticker, as_of)
);
create index if not exists ticker_phase_changes_asof_idx on ticker_phase_changes (as_of desc);

alter table ticker_technicals enable row level security;
alter table ticker_phase_changes enable row level security;
drop policy if exists ticker_technicals_read on ticker_technicals;
create policy ticker_technicals_read on ticker_technicals for select using (true);
drop policy if exists ticker_phase_changes_read on ticker_phase_changes;
create policy ticker_phase_changes_read on ticker_phase_changes for select using (true);
