-- Trader chat: the conversation with the trading engine, and the playbook
-- (guidelines) changes it suggests. A suggestion only reaches a mandate when the
-- owner approves it. Service-role only (RLS on, no policies).
create table if not exists trader_messages (
  id bigserial primary key,
  user_id uuid not null,
  mandate_id uuid references trading_mandates(id) on delete cascade,
  chat_id text not null,
  telegram_message_id bigint,
  role text not null check (role in ('user','assistant')),
  content text not null,
  created_at timestamptz not null default now()
);
create index if not exists trader_messages_chat_idx on trader_messages (chat_id, user_id, created_at desc);
-- Telegram redelivers updates it thinks failed; one question gets one answer.
create unique index if not exists trader_messages_tg_once on trader_messages (chat_id, telegram_message_id) where telegram_message_id is not null;
alter table trader_messages enable row level security;

create table if not exists trader_playbook_proposals (
  id uuid primary key default gen_random_uuid(),
  mandate_id uuid not null references trading_mandates(id) on delete cascade,
  user_id uuid not null,
  summary text not null,
  old_guidelines text not null,
  new_guidelines text not null,
  status text not null default 'pending' check (status in ('pending','applied','skipped','stale')),
  created_at timestamptz not null default now(),
  decided_at timestamptz
);
create index if not exists trader_playbook_proposals_mandate_idx on trader_playbook_proposals (mandate_id, created_at desc);
alter table trader_playbook_proposals enable row level security;
