-- Compact daily series for the Tape/sector charts: last ~252 sessions of closes,
-- 20/50/200-day averages and the trend phase each day. Written by the technicals
-- refresh so pages never fetch price data on render. Shape: see src/lib/technicals/series.ts.
alter table ticker_technicals add column if not exists series jsonb;
