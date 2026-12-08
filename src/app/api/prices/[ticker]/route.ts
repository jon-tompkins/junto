import { NextRequest, NextResponse } from 'next/server';
import { canonicalTicker } from '@/lib/instruments';
import { fetchCurrentPrice } from '@/lib/prices';

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ ticker: string }> },
) {
  const { ticker: raw } = await params;
  const ticker = canonicalTicker(decodeURIComponent(raw));
  const price = await fetchCurrentPrice(ticker);
  if (price == null) return NextResponse.json({ error: 'not found' }, { status: 404 });
  return NextResponse.json({ ticker, price });
}
