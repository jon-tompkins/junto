-- Auto-rebalance for baskets. All tables are service-role only (RLS on, no policies):
-- private baskets and encrypted agent keys must never be readable with the public anon key.
alter table baskets enable row level security;

-- One trade-only Hyperliquid agent key per owner wallet, AES-256-GCM encrypted (lib/trading/crypto.ts).
create table if not exists basket_agent_keys (
  owner text primary key,
  agent_address text not null,
  key_enc text not null,
  created_at timestamptz not null default now()
);
alter table basket_agent_keys enable row level security;

-- Per-basket opt-in.
create table if not exists basket_auto (
  basket_id uuid primary key references baskets(id) on delete cascade,
  owner text not null,
  enabled boolean not null default true,
  gross_usd numeric not null,            -- basket gross notional at last check/rebalance (display)
  max_turnover_usd numeric not null,     -- hard cap on total $ traded in one rebalance
  status text not null default 'ok',
  fail_count int not null default 0,
  last_checked_at timestamptz,
  last_rebalanced_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists basket_auto_enabled on basket_auto (enabled) where enabled;
alter table basket_auto enable row level security;

create table if not exists basket_events (
  id bigserial primary key,
  basket_id uuid,
  owner text not null,
  at timestamptz not null default now(),
  kind text not null,                    -- enabled|disabled|rebalanced|paused|error
  detail jsonb not null default '{}'::jsonb
);
create index if not exists basket_events_owner_at on basket_events (owner, at desc);
alter table basket_events enable row level security;
