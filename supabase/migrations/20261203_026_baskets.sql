-- BYOB baskets: weighted long/short legs on Hyperliquid markets. Owned by a wallet address.
create table if not exists baskets (
  id uuid primary key default gen_random_uuid(),
  owner text not null,                 -- lowercased 0x wallet
  symbol text not null,
  description text not null default '',
  legs jsonb not null,                 -- [{ market: 'BTC', side: 'long'|'short', weight: 50 }] weights sum to 100
  drift_pct numeric not null default 20,
  is_public boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists baskets_owner_symbol on baskets (owner, lower(symbol));
create index if not exists baskets_public on baskets (is_public) where is_public;
