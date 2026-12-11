-- Daily position review runs once per UTC day per mandate (it was re-running on
-- every HL tick whenever it proposed nothing — ~30x/day). Claimed atomically in tick.ts.
alter table trading_mandates add column if not exists position_review_date date;
