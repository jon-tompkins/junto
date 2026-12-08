import { getSupabase } from '@/lib/db/client';
import { canonicalTicker, tickerSpellings } from '@/lib/instruments';
import { isPriceable, resolveListedClass, type AssetClass } from '@/lib/prices';
import { shortHistoryAction } from './class';
import { fetchBars } from './bars';
import { buildSeries } from './series';
import { classifyPhase } from './phase';
import { BENCHMARKS, BENCHMARK_BY_TICKER, sectorEtf, industryEtf } from './universe';

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';
const PROFILE_TTL_DAYS = 90;
// Pegged coins have no trend to read.
const STABLES = new Set(['USDC', 'USDT', 'DAI', 'FRAX', 'TUSD', 'BUSD', 'UST', 'USDE', 'PYUSD', 'FDUSD', 'USD1']);

async function nasdaqProfile(ticker: string): Promise<{ sector: string | null; industry: string | null } | null> {
  try {
    const res = await fetch(`https://api.nasdaq.com/api/quote/${encodeURIComponent(ticker)}/summary?assetclass=stocks`, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return null;
    const d = (await res.json())?.data?.summaryData;
    if (!d) return null;
    const v = (x: { value?: string } | undefined) => (x?.value && x.value !== 'N/A' ? x.value : null);
    return { sector: v(d.Sector), industry: v(d.Industry) };
  } catch {
    return null;
  }
}

/** Names worth a daily read: anything a tracked source has talked about in ~4 months. */
export async function nameUniverse(days: number): Promise<string[]> {
  const supabase = getSupabase();
  const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
  const seen = new Set<string>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from('source_positions')
      .select('ticker, asset_class')
      .gte('last_mentioned', since)
      .range(from, from + 999);
    if (error) throw error;
    for (const r of data ?? []) {
      const t = canonicalTicker(String(r.ticker || ''));
      if (t && !STABLES.has(t) && isPriceable(t, r.asset_class as AssetClass)) seen.add(t);
    }
    if (!data || data.length < 1000) break;
  }
  return [...seen];
}

export interface RefreshResult {
  universe: number;
  attempted: number;
  written: number;
  noData: number;
  changes: number;
  profiles: number;
  ms: number;
  remaining: number;
}

/**
 * Recompute phases. Benchmarks first, then names oldest-updated first, inside a time
 * budget so a 300s cron never times out; the next run picks up where this one stopped.
 */
export async function refreshTechnicals(opts: { budgetMs?: number; concurrency?: number; days?: number; only?: string[] } = {}): Promise<RefreshResult> {
  const t0 = Date.now();
  const budget = opts.budgetMs ?? 240_000;
  const conc = opts.concurrency ?? 6;
  const supabase = getSupabase();

  const names = (opts.only ?? (await nameUniverse(opts.days ?? 120))).map((n) => canonicalTicker(n));
  const all = [...new Set([...BENCHMARKS.map((b) => b.ticker), ...names])];

  // Coins missing from prices.ts CRYPTO_TICKERS (ZEC, HYPE…) would be fetched as stocks;
  // trust the extractor's asset_class label instead — by majority, so a symbol shared by a
  // coin and a stock (STX = Seagate vs Stacks) follows how sources actually use it rather
  // than flipping to crypto on a single stray label. EQUITY_DESPITE_CRYPTO (ANT) ignores
  // that vote: the listed equity wins even when some rows still say crypto.
  const labelVotes = new Map<string, number>(); // +1 crypto, -1 equity, keyed by canonical symbol
  let votesOk = true;
  for (let i = 0; i < all.length && votesOk; i += 300) {
    const slice = all.slice(i, i + 300);
    const wanted = new Set(slice);
    const queryTickers = [...new Set(slice.flatMap((t) => tickerSpellings(t)))];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase
        .from('source_positions')
        .select('ticker, asset_class')
        .in('asset_class', ['crypto', 'equity'])
        .in('ticker', queryTickers)
        .order('ticker')
        .order('source_id')
        .range(from, from + 999);
      if (error) {
        console.error('[technicals] asset_class vote query failed; will not delete rows', error.message);
        votesOk = false;
        break;
      }
      for (const r of data ?? []) {
        const t = canonicalTicker(String(r.ticker));
        if (!wanted.has(t)) continue;
        labelVotes.set(t, (labelVotes.get(t) ?? 0) + (r.asset_class === 'crypto' ? 1 : -1));
      }
      if (!data || data.length < 1000) break;
    }
  }

  const existing = new Map<string, { phase: string; phase_since: string | null; updated_at: string; profile_checked_at: string | null; sector: string | null; industry: string | null }>();
  for (let i = 0; i < all.length; i += 300) {
    const { data, error } = await supabase
      .from('ticker_technicals')
      .select('ticker, phase, phase_since, updated_at, profile_checked_at, sector, industry')
      .in('ticker', all.slice(i, i + 300));
    if (error) throw error;
    for (const r of data ?? []) existing.set(r.ticker, r);
  }

  // Skip anything already refreshed in the last 18h; benchmarks lead, then stalest names.
  const fresh = (t: string) => {
    const e = existing.get(t);
    return e && Date.now() - new Date(e.updated_at).getTime() < 18 * 3600e3;
  };
  const queue = all
    .filter((t) => opts.only || !fresh(t))
    .sort((a, b) => {
      const ba = BENCHMARK_BY_TICKER.has(a) ? 0 : 1, bb = BENCHMARK_BY_TICKER.has(b) ? 0 : 1;
      if (ba !== bb) return ba - bb;
      return (existing.get(a)?.updated_at ?? '').localeCompare(existing.get(b)?.updated_at ?? '');
    });

  let attempted = 0, written = 0, noData = 0, changes = 0, profiles = 0;
  let idx = 0;

  async function one(ticker: string) {
    const bench = BENCHMARK_BY_TICKER.get(ticker);
    const cls = resolveListedClass(ticker, labelVotes.get(ticker) ?? 0);
    const got = await fetchBars(ticker, bench && ticker !== 'BTC' ? 'etf' : cls === 'crypto' ? 'crypto' : undefined);
    const res = got && classifyPhase(got.bars);
    if (!got || !res) {
      // A listed equity with fewer than MIN_BARS sessions (ANT since 2026-11-19)
      // cannot grow a phase yet. Drop a stored coin row so it is not served
      // until the equity itself has enough history. The next cron no-ops.
      const prev = existing.get(ticker);
      if (got && shortHistoryAction({
        ticker,
        barCount: got.bars.c.length,
        storedSector: prev?.sector ?? null,
        cryptoVote: labelVotes.get(ticker) ?? 0,
        votesOk,
      }) === 'clear') {
        const { data: full, error: readErr } = await supabase
          .from('ticker_technicals')
          .select('*')
          .eq('ticker', ticker)
          .maybeSingle();
        console.log('[technicals] deleting stale technicals row', JSON.stringify({
          ticker,
          barCount: got.bars.c.length,
          resolved: cls,
          read_error: readErr?.message ?? null,
          row: full,
        }));
        const { error } = await supabase.from('ticker_technicals').delete().eq('ticker', ticker);
        if (error) throw error;
        existing.delete(ticker);
        written++;
        return;
      }
      noData++;
      return;
    }
    const prev = existing.get(ticker);
    const changed = !prev || prev.phase !== res.phase;

    let sector = prev?.sector ?? null, industry = prev?.industry ?? null;
    let profileAt = prev?.profile_checked_at ?? null;
    const isEquityName = !bench && cls === 'equity' && got.source !== 'hyperliquid';
    // A name re-classified coin → equity still carries sector 'Crypto'; re-profile it now.
    const profileStale = !profileAt || prev?.sector === 'Crypto' || Date.now() - new Date(profileAt).getTime() > PROFILE_TTL_DAYS * 864e5;
    if (isEquityName && profileStale && profiles < 200) {
      const p = await nasdaqProfile(ticker);
      profiles++;
      profileAt = new Date().toISOString();
      if (p) ({ sector, industry } = p);
    }
    // Coins: 'Crypto' sector (no ETF) so the Tape uses BTC, not SPY, as the market tier.
    if (!bench && cls === 'crypto') {
      sector = 'Crypto';
      industry = null;
    }

    const row = {
      ticker,
      kind: bench?.tier ?? 'name',
      phase: res.phase,
      prev_phase: changed ? prev?.phase ?? null : undefined,
      phase_since: changed ? res.asOf : prev?.phase_since ?? res.asOf,
      score: res.score,
      as_of: res.asOf,
      metrics: res.metrics,
      sector,
      industry,
      sector_etf: bench ? null : sectorEtf(sector),
      industry_etf: bench ? null : industryEtf(industry),
      profile_checked_at: profileAt,
      bar_source: got.source,
      series: buildSeries(got.bars),
      updated_at: new Date().toISOString(),
    };
    if (row.prev_phase === undefined) delete (row as Partial<typeof row>).prev_phase;
    const { error } = await supabase.from('ticker_technicals').upsert(row, { onConflict: 'ticker' });
    if (error) throw error;
    written++;
    if (changed && prev) {
      changes++;
      await supabase
        .from('ticker_phase_changes')
        .upsert({ ticker, from_phase: prev.phase, to_phase: res.phase, as_of: res.asOf }, { onConflict: 'ticker,as_of' });
    }
  }

  async function worker() {
    while (idx < queue.length && Date.now() - t0 < budget) {
      const t = queue[idx++];
      attempted++;
      try {
        await one(t);
      } catch (e) {
        console.error('[technicals]', t, e instanceof Error ? e.message : e);
      }
    }
  }
  await Promise.all(Array.from({ length: conc }, worker));

  return {
    universe: all.length,
    attempted,
    written,
    noData,
    changes,
    profiles,
    ms: Date.now() - t0,
    remaining: Math.max(0, queue.length - idx),
  };
}
