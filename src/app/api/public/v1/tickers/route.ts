import { NextResponse } from 'next/server';
import { LIVE_DAYS, getTickerRows } from '@/lib/public-feed/tickers';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// GET /api/public/v1/tickers — every name in the trend universe, flattened for a screener (50kfeet.com/screen):
//   the name's own trend phase, its sector ETF's and industry ETF's phase, and the live stance of tracked
//   (non-wire) voices on it. One row per ticker. Cached 15 min at the edge; phases move once a day.
export async function GET() {
  try {
    const rows = await getTickerRows();
    return NextResponse.json(
      { generated: new Date().toISOString(), liveDays: LIVE_DAYS, rows },
      { headers: { 'Cache-Control': 'public, s-maxage=900, stale-while-revalidate=3600', 'Access-Control-Allow-Origin': '*' } },
    );
  } catch (e: any) {
    console.error('[public/v1/tickers]', e?.message);
    return NextResponse.json({ error: 'Query failed' }, { status: 500 });
  }
}
