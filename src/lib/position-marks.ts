import { getSupabase } from '@/lib/db/client';
import {
  reconcileEntry,
  classifyTicker, yahooSymbol, fetchDailyBars, entryBarIndex, preMoveFromBars,
  reactionFields, benchmarkTicker, isPriceable, isPriceableInstrument, type AssetClass, type DailyBars,
  isCollisionToken, symbolForClass, callPriceClass, pickSeriesByEntry, type PriceType,
} from '@/lib/prices';
import { isUnpricedCall } from '@/lib/instruments';

/**
 * Mark every OPEN directional analyst position to market so smart-money scoring
 * can count open calls (leaderboard.ts weights them below closed calls). One daily
 * Yahoo fetch per distinct ticker covers entry bar, pre-call move and latest close.
 * Return math mirrors closed calls: stored entry_price → latest close, × stance sign.
 */
export async function markOpenPositions(opts: { concurrency?: number } = {}) {
  const concurrency = opts.concurrency ?? 8;
  const supabase = getSupabase();

  const positions: Array<{ source_id: string; ticker: string; stance: string; since: string | null; entry_price: number | null; asset_class: AssetClass }> = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from('source_positions')
      .select('source_id, ticker, stance, since, entry_price, asset_class')
      .in('stance', ['bullish', 'bearish'])
      .not('entry_price', 'is', null)
      .not('since', 'is', null)
      .range(from, from + 999);
    if (error) throw error;
    positions.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }

  const now = Math.floor(Date.now() / 1000);
  const earliest = positions.reduce((m, p) => Math.min(m, new Date(p.since!).getTime() / 1000), now);
  const period1 = Math.floor(earliest) - 100 * 86_400; // covers the pre-move vol window
  // Keyed by Yahoo SYMBOL so a collision ticker (CVX/CAKE) can carry both the
  // stock series and the token series (CVX-USD) and each call picks its own.
  const bars = new Map<string, DailyBars | null>();
  const symbols = new Set<string>(['SPY', 'BTC-USD']);
  const tickers = [...new Set(positions.map((p) => p.ticker))].filter((t) => yahooSymbol(t));
  for (const t of tickers) {
    symbols.add(yahooSymbol(t)!);
    if (isCollisionToken(t)) symbols.add(symbolForClass(t, 'crypto')!);
  }
  const symList = [...symbols];
  for (let i = 0; i < symList.length; i += concurrency) {
    await Promise.all(
      symList.slice(i, i + concurrency).map(async (s) => {
        bars.set(s, await fetchDailyBars(s, period1, now + 86_400));
      }),
    );
  }
  const closeAtEntry = (b: DailyBars | null | undefined, type: PriceType, since: string) => {
    if (!b || !b.c.length) return null;
    const i = entryBarIndex(b, type, since);
    return i >= 0 ? b.c[i] : null;
  };

  const updates: Array<{ source_id: string; ticker: string; patch: Record<string, unknown> }> = [];
  for (const p of positions) {
    const storedEntry = Number(p.entry_price);
    // Collision symbol: mark on the series the stored entry came from, else the label.
    let type: PriceType = callPriceClass(p.ticker, p.asset_class);
    if (isCollisionToken(p.ticker)) {
      const picked = pickSeriesByEntry(
        storedEntry,
        closeAtEntry(bars.get(symbolForClass(p.ticker, 'crypto')!), 'crypto', p.since!),
        closeAtEntry(bars.get(symbolForClass(p.ticker, 'equity')!), 'equity', p.since!),
      );
      if (picked) type = picked;
    }
    const sym = symbolForClass(p.ticker, type);
    const b = sym ? bars.get(sym) : null;
    if (!b || b.c.length === 0 || !storedEntry) continue;
    // Theme colliding with a real ticker ("AI" → C3.ai): never mark it.
    if (!isPriceable(p.ticker, p.asset_class) || isUnpricedCall(p.ticker, p.since) || !isPriceableInstrument(p.asset_class, b.instrumentType)) continue;
    const sign = p.stance === 'bullish' ? 1 : -1;
    const idx = entryBarIndex(b, type, p.since!);
    // Same series for entry and mark: fixes instrument mixups / bad prints.
    const { entry: reconciled, repriced } = reconcileEntry(storedEntry, idx >= 0 ? b.c[idx] : null);
    const entry = reconciled ?? storedEntry;
    const mark = b.c[b.c.length - 1];
    const mark_return_pct = (mark / entry - 1) * 100 * sign;

    let benchmark_return_pct: number | null = null;
    const bmT = benchmarkTicker(p.ticker, type);
    const bm = bmT ? bars.get(yahooSymbol(bmT)!) : null;
    if (bmT && bm && bm.c.length) {
      const bi = entryBarIndex(bm, classifyTicker(bmT), p.since!);
      if (bi >= 0) benchmark_return_pct = (bm.c[bm.c.length - 1] / bm.c[bi] - 1) * 100 * sign;
    }

    updates.push({
      source_id: p.source_id,
      ticker: p.ticker,
      patch: {
        ...(repriced ? { entry_price: entry } : {}),
        mark_price: mark,
        mark_return_pct,
        benchmark_return_pct,
        mark_alpha_pct: benchmark_return_pct != null ? mark_return_pct - benchmark_return_pct : null,
        ...reactionFields(idx >= 0 ? preMoveFromBars(b, idx) : null, sign),
        marked_at: new Date().toISOString(),
      },
    });
  }

  let written = 0, failed = 0;
  for (let i = 0; i < updates.length; i += 10) {
    await Promise.all(
      updates.slice(i, i + 10).map(async (u) => {
        const { error } = await supabase
          .from('source_positions')
          .update(u.patch)
          .eq('source_id', u.source_id)
          .eq('ticker', u.ticker);
        if (error) failed++;
        else written++;
      }),
    );
  }
  return { positions: positions.length, tickers: tickers.length, symbols: symList.length, marked: updates.length, written, failed };
}
