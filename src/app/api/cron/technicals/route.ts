import { NextRequest, NextResponse } from 'next/server';
import { withCronAlert } from '@/lib/cron-alert';
import { refreshTechnicals } from '@/lib/technicals/refresh';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

// Daily after the US close (+ a catch-up run): price-only trend phase for every
// tracked name and the market/sector/industry ETFs. No LLM; free price endpoints.
async function cronGet(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: 'Cron not configured' }, { status: 500 });
  if (req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    return NextResponse.json(await refreshTechnicals());
  } catch (e) {
    const message = e instanceof Error ? e.message : 'failed';
    console.error('[technicals]', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export const GET = withCronAlert('/api/cron/technicals', cronGet);
