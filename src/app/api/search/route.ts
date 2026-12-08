import { NextRequest, NextResponse } from 'next/server';
import { getSupabase } from '@/lib/db/client';
import { positionActiveSince } from '@/lib/position-freshness';
import { chooseCanonicalSpelling, comparisonKey } from '@/lib/positions/theme-keys';

export const dynamic = 'force-dynamic';

// Universal search: tickers + profiles (sources). Powers the nav search bar.
export async function GET(req: NextRequest) {
  const raw = (req.nextUrl.searchParams.get('q') || '').trim();
  if (raw.length < 2) return NextResponse.json({ sources: [], tickers: [] });
  // Strip chars that would break a PostgREST or()/ilike filter.
  const q = raw.replace(/[,()%*]/g, '').trim();
  if (q.length < 2) return NextResponse.json({ sources: [], tickers: [] });

  const supabase = getSupabase();
  const like = `%${q}%`;

  const [sourcesRes, posRes] = await Promise.all([
    supabase
      .from('sources')
      .select('handle_or_url, display_name, avatar_url')
      .or(`handle_or_url.ilike.${like},display_name.ilike.${like}`)
      .limit(6),
    supabase
      .from('source_positions')
      .select('ticker')
      .ilike('ticker', `${q.toUpperCase()}%`)
      .gte('last_mentioned', positionActiveSince())
      .limit(40),
  ]);

  const spellingCounts = new Map<string, Map<string, number>>();
  for (const r of posRes.data || []) {
    const raw = String((r as { ticker: string }).ticker ?? '').trim();
    if (!raw) continue;
    const bucket = comparisonKey(raw);
    const counts = spellingCounts.get(bucket) ?? new Map<string, number>();
    counts.set(raw, (counts.get(raw) ?? 0) + 1);
    spellingCounts.set(bucket, counts);
  }
  const tickers = [...spellingCounts.values()].map((counts) =>
    chooseCanonicalSpelling([...counts].map(([spelling, count]) => ({ spelling, count }))),
  );
  // Always let the user jump to a ticker they typed, even if it's not tracked yet.
  const typed = q.toUpperCase();
  if (/^[A-Z]{1,6}$/.test(typed) && !tickers.includes(typed)) tickers.unshift(typed);

  return NextResponse.json({
    tickers: tickers.slice(0, 6),
    sources: (sourcesRes.data || []).map((s: any) => ({
      handle: s.handle_or_url,
      display_name: s.display_name,
      avatar_url: s.avatar_url,
    })),
  });
}
