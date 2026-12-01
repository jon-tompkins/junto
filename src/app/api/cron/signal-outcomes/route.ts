import { NextRequest, NextResponse } from 'next/server';
import { trackSignalOutcomes } from '@/lib/trading/signal-outcomes';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

// Every few hours: mark forward returns on every HL signal (traded or rejected) — the shadow ledger.
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: 'Cron not configured' }, { status: 500 });
  if (req.headers.get('authorization') !== `Bearer ${secret}`) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    return NextResponse.json({ ok: true, ...(await trackSignalOutcomes()) });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: String(e?.message || e) }, { status: 500 });
  }
}
