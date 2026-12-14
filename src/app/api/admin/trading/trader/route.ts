import { NextRequest, NextResponse } from 'next/server';
import { isAdminUser } from '@/lib/admin';
import { getMandateById } from '@/lib/trading/db';
import { askTrader } from '@/lib/trading/trader/chat';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

// POST /api/admin/trading/trader { mandate_id, text }  (Bearer CRON_SECRET)
// Ask the trader a question without Telegram, to check its answers. Nothing is
// saved or changed: no history, no proposal.
export async function POST(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const body = await req.json().catch(() => null);
  if (typeof body?.mandate_id !== 'string' || typeof body?.text !== 'string' || !body.text.trim()) {
    return NextResponse.json({ error: 'mandate_id and text are required' }, { status: 400 });
  }
  const m = await getMandateById(body.mandate_id);
  if (!m) return NextResponse.json({ error: 'mandate not found' }, { status: 404 });
  try {
    const reply = await askTrader({ userId: m.user_id, chatId: m.telegram_chat_id ?? 'preview', mandateId: m.id, text: body.text, dryRun: true });
    return NextResponse.json({ owner_is_admin: await isAdminUser(m.user_id), reply });
  } catch (err) {
    console.error('[trader preview]', err);
    return NextResponse.json({ error: err instanceof Error ? err.message : 'failed' }, { status: 500 });
  }
}
