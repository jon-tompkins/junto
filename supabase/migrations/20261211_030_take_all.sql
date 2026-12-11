-- A/B "take-all" sleeve (Dec 11): a mandate in decide_mode='take_all' skips the
-- LLM decide step and catch-ups — every fresh roster event that clears the code
-- gates is taken. max_drawdown_pct pauses new entries once equity falls that far
-- below capital_allotted_usd (whole-sleeve kill switch, not daily).
alter table trading_mandates add column if not exists decide_mode text not null default 'llm';
alter table trading_mandates drop constraint if exists trading_mandates_decide_mode_check;
alter table trading_mandates add constraint trading_mandates_decide_mode_check check (decide_mode in ('llm','take_all'));
alter table trading_mandates add column if not exists max_drawdown_pct numeric;
