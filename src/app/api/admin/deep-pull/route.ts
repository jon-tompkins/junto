import { NextRequest, NextResponse } from 'next/server';
import { getSupabase } from '@/lib/db/client';
import { startBatchRun } from '@/lib/twitter/apify-client';
import { createPendingRun } from '@/lib/db/apify-runs';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// One-off history pull for a single tracked source (e.g. a newly added account).
// POST ?handle=foo&days=90&max=600 with Bearer CRON_SECRET. collect-twitter ingests results.
export async function POST(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: 'Cron not configured' }, { status: 500 });
  if (req.headers.get('authorization') !== `Bearer ${secret}`) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const q = new URL(req.url).searchParams;
  const handle = (q.get('handle') || '').replace('@', '').toLowerCase();
  const days = Math.min(Math.max(parseInt(q.get('days') || '90', 10) || 90, 1), 365);
  const max = Math.min(Math.max(parseInt(q.get('max') || '600', 10) || 600, 1), 2000);
  if (!handle) return NextResponse.json({ error: 'handle required' }, { status: 400 });
  const { data: src } = await getSupabase().from('sources').select('id').eq('type', 'twitter').eq('handle_or_url', handle).maybeSingle();
  if (!src) return NextResponse.json({ error: 'unknown source' }, { status: 404 });
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const { runId } = await startBatchRun([handle], max, since, '/api/admin/deep-pull');
  await createPendingRun({ runId, handleSourceMap: { [handle]: src.id }, sinceDate: since });
  return NextResponse.json({ ok: true, runId, handle, days, max });
}
