-- Shadow ledger: forward outcomes for every trading signal (traded OR rejected),
-- so the mandate can learn from signals it never took. Returns are directional
-- (positive = the signal's side was right), measured from the signal's tick time.
create table if not exists trading_signal_outcomes (
  signal_id uuid primary key references trading_signals(id) on delete cascade,
  mandate_id uuid not null,
  ticker text not null,
  direction text,
  conviction int,
  kind text,            -- 'event' | 'catch_up'
  trader text,          -- short wallet address from source_urls (0xabcdef)
  decision text,
  tick_at timestamptz not null,
  entry_px numeric,
  ret_1h numeric, ret_4h numeric, ret_24h numeric, ret_48h numeric,  -- directional %
  mfe_pct numeric, mae_pct numeric,                                   -- best / worst excursion within 48h
  complete boolean not null default false,
  note text,
  updated_at timestamptz not null default now()
);
create index if not exists trading_signal_outcomes_mandate_tick on trading_signal_outcomes(mandate_id, tick_at desc);
create index if not exists trading_signal_outcomes_trader on trading_signal_outcomes(mandate_id, trader);
