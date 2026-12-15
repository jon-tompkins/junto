import { NextRequest, NextResponse } from 'next/server';
import { getSupabase } from '@/lib/db/client';
import { sendLeadRead } from '@/lib/email/lead-send';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

// Weekly (Mon 14:00 UTC): a short update for each ticker/pulse/dispatch email lead that hasn't unsubscribed.
// Skips leads younger than 5 days (they just got the initial read) and anyone sent in the last 6.
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: 'Cron not configured' }, { status: 500 });
  if (req.headers.get('authorization') !== `Bearer ${secret}`) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const dry = req.nextUrl.searchParams.get('dry') === '1';
  const sb = getSupabase();
  const now = Date.now();
  const { data, error } = await sb.from('waitlist').select('id, email, source, subject, created_at, last_digest_at')
    .in('source', ['ticker', 'pulse', 'dispatch']).is('unsubscribed_at', null)
    .lte('created_at', new Date(now - 5 * 864e5).toISOString()).limit(500);
  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  const due = (data ?? []).filter((r) => !r.last_digest_at || Date.parse(r.last_digest_at) < now - 6 * 864e5);
  let sent = 0, skipped = 0, failed = 0;
  for (const r of due) {
    if (dry) { skipped++; continue; }
    try {
      if (await sendLeadRead(r, true)) {
        sent++;
        await sb.from('waitlist').update({ last_digest_at: new Date().toISOString() }).eq('id', r.id);
      } else skipped++;
    } catch (e) { failed++; console.error('[lead-digest]', r.id, e instanceof Error ? e.message : e); }
    await new Promise((res) => setTimeout(res, 600)); // Resend rate limit
  }
  return NextResponse.json({ ok: true, dry, leads: data?.length ?? 0, due: due.length, sent, skipped, failed });
}
