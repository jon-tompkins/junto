-- MCP connector usage log: one row per tools/call (and initialize), for lens demand data.
create table if not exists mcp_calls (
  id bigserial primary key,
  at timestamptz not null default now(),
  method text not null,
  tool text,
  lens text,
  args jsonb,
  client text,
  ua text,
  ip_hash text,
  ok boolean not null default true,
  ms integer
);
create index if not exists mcp_calls_at_idx on mcp_calls (at desc);
create index if not exists mcp_calls_lens_idx on mcp_calls (lens, at desc);
alter table mcp_calls enable row level security;
