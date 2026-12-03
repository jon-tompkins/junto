import { classifyTicker } from '@/lib/prices';
import type { Bars } from './phase';

// One year of daily OHLCV for a symbol. Yahoo first (one call, has volume); Nasdaq's
// public historical endpoint as fallback (Yahoo 429s some hosts). Both free.

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';

async function yahooBars(symbol: string): Promise<Bars | null> {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=14mo`;
    // Plain UA on purpose: Yahoo 429s full browser UA strings from some hosts.
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(6000) });
    if (!res.ok) return null;
    const r = (await res.json())?.chart?.result?.[0];
    const t: number[] | undefined = r?.timestamp;
    const q = r?.indicators?.quote?.[0];
    if (!Array.isArray(t) || !q) return null;
    const out: Bars = { d: [], c: [], h: [], l: [], v: [] };
    for (let i = 0; i < t.length; i++) {
      if (typeof q.close?.[i] !== 'number') continue;
      out.d.push(new Date(t[i] * 1000).toISOString().slice(0, 10));
      out.c.push(q.close[i]);
      out.h!.push(q.high?.[i] ?? q.close[i]);
      out.l!.push(q.low?.[i] ?? q.close[i]);
      out.v!.push(q.volume?.[i] ?? 0);
    }
    return out.c.length ? out : null;
  } catch {
    return null;
  }
}

const num = (s: unknown) => (typeof s === 'string' ? parseFloat(s.replace(/[$,]/g, '')) : NaN);

async function nasdaqBars(symbol: string, assetclass: 'stocks' | 'etf' | 'crypto'): Promise<Bars | null> {
  try {
    const to = new Date().toISOString().slice(0, 10);
    const from = new Date(Date.now() - 420 * 864e5).toISOString().slice(0, 10);
    const url = `https://api.nasdaq.com/api/quote/${encodeURIComponent(symbol)}/historical?assetclass=${assetclass}&fromdate=${from}&limit=400&todate=${to}`;
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const rows: Array<Record<string, string>> = (await res.json())?.data?.tradesTable?.rows ?? [];
    if (!rows.length) return null;
    const out: Bars = { d: [], c: [], h: [], l: [], v: [] };
    for (const x of rows.slice().reverse()) {
      const c = num(x.close);
      if (!Number.isFinite(c)) continue;
      const [mm, dd, yy] = String(x.date).split('/');
      out.d.push(`${yy}-${mm}-${dd}`);
      out.c.push(c);
      out.h!.push(num(x.high) || c);
      out.l!.push(num(x.low) || c);
      out.v!.push(num(x.volume) || 0);
    }
    return out.c.length ? out : null;
  } catch {
    return null;
  }
}

/** `kind` hint lets ETFs skip the stocks→etf retry on Nasdaq. */
export async function fetchBars(ticker: string, kind?: 'etf'): Promise<{ bars: Bars; source: 'yahoo' | 'nasdaq' } | null> {
  const type = classifyTicker(ticker);
  if (type === 'theme') return null;
  const y = await yahooBars(type === 'crypto' ? `${ticker}-USD` : ticker);
  if (y) return { bars: y, source: 'yahoo' };
  if (type === 'crypto') {
    const b = await nasdaqBars(ticker, 'crypto');
    return b ? { bars: b, source: 'nasdaq' } : null;
  }
  const order: Array<'stocks' | 'etf'> = kind === 'etf' ? ['etf', 'stocks'] : ['stocks', 'etf'];
  for (const cls of order) {
    const b = await nasdaqBars(ticker, cls);
    if (b) return { bars: b, source: 'nasdaq' };
  }
  return null;
}
