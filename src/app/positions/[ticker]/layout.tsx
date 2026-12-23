import { Metadata } from 'next';
import { unstable_cache } from 'next/cache';
import { getSupabase } from '@/lib/db/client';
import { isPositionActive } from '@/lib/position-freshness';
import { selectPosition } from '@/lib/positions/theme-keys';

async function loadTickerStats(ticker: string) {
  const supabase = getSupabase();
  const { data, error } = await supabase.from('source_analyst_profiles').select('positions');
  if (error) throw error;
  const breakdown = { bullish: 0, bearish: 0, cautious: 0, neutral: 0 };
  let total = 0;
  for (const p of data || []) {
    const positions = (p.positions as Record<string, { stance: string; last_mentioned?: string | null; since?: string | null; asset_class?: string }>) || {};
    const selected = selectPosition(positions, ticker);
    if (!selected || !isPositionActive(selected.position)) continue;
    total += 1;
    const s = selected.position.stance as keyof typeof breakdown;
    if (s in breakdown) breakdown[s] += 1;
  }
  return { total, breakdown };
}

// Metadata runs on every page view and crawler hit, and the loader reads every
// profile's positions blob to count holders. The counts move a few times a day, so
// keep the small per-ticker result in the data cache instead of re-reading the table.
// Errors are not cached: a failed lookup still falls through to the generic copy.
const getTickerStats = (ticker: string) =>
  unstable_cache(() => loadTickerStats(ticker), ['ticker-meta-stats', ticker], { revalidate: 600 })();

export async function generateMetadata({ params }: { params: Promise<{ ticker: string }> }): Promise<Metadata> {
  const { ticker: raw } = await params;
  const ticker = decodeURIComponent(raw).trim();

  let stats = { total: 0, breakdown: { bullish: 0, bearish: 0, cautious: 0, neutral: 0 } };
  let known = true;
  try {
    stats = await getTickerStats(ticker);
    known = stats.total > 0;
  } catch {
    // fall through to generic copy
  }

  const parts: string[] = [];
  if (stats.total > 0) {
    parts.push(`Tracked by ${stats.total} analyst${stats.total === 1 ? '' : 's'}`);
    const lean: string[] = [];
    if (stats.breakdown.bullish) lean.push(`${stats.breakdown.bullish} bullish`);
    if (stats.breakdown.bearish) lean.push(`${stats.breakdown.bearish} bearish`);
    if (lean.length) parts.push(lean.join(', '));
  }
  const lead = parts.length ? parts.join(' · ') + '. ' : '';
  const description =
    `$${ticker} on MyJunto. ${lead}See who's holding it, their entries, targets, and how the calls are playing out.`.substring(0, 200);

  const title = `$${ticker}`;
  return {
    title,
    description,
    // Any string renders a 200 here, so keep tickers nobody tracks out of search.
    // A failed lookup leaves the page indexable.
    ...(known ? {} : { robots: { index: false, follow: true } }),
    openGraph: { title: `$${ticker} | MyJunto`, description, type: 'website' },
    twitter: { card: 'summary_large_image', title: `$${ticker} | MyJunto`, description },
  };
}

export default function PositionLayout({ children }: { children: React.ReactNode }) {
  return children;
}
