-- Telegram alert for notable blocked HL entries (Jon, Dec 31 2026): chase /
-- exposure / tape gates and engine rejections at conviction >= 3. Opt-in per mandate.
alter table trading_mandates add column if not exists notify_blocked boolean not null default false;
