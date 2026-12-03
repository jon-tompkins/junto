import { NextRequest, NextResponse } from 'next/server';
import { runAll } from '@/lib/trading/basket-auto';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

// Rebalances opted-in baskets whose drift exceeds their threshold. See lib/trading/basket-auto.ts.
export async function POST(req: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) return NextResponse.json({ error: 'CRON_SECRET not set' }, { status: 500 });
  if (req.headers.get('authorization') !== `Bearer ${cronSecret}`) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const results = await runAll();
  return NextResponse.json({ ok: true, results });
}
export async function GET(req: NextRequest) { return POST(req); }
