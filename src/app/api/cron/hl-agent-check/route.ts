import { NextRequest, NextResponse } from 'next/server';
import { getSupabase } from '@/lib/db/client';
import { decryptSecret } from '@/lib/trading/crypto';
import { notifyMandate } from '@/lib/trading/autopilot';
import { checkHlAgent, daysLeft, AGENT_EXPIRY_WARN_DAYS, AGENT_FIX_STEPS } from '@/lib/trading/hl-agent-check';
import type { Mandate } from '@/lib/trading/types';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Daily: for every active HL mandate with an agent key, confirm the API wallet
// is still approved on Hyperliquid and warn (Telegram) when it's missing or
// within AGENT_EXPIRY_WARN_DAYS of expiring. ?dry_run=1 = report only.
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: 'Cron not configured' }, { status: 500 });
  if (req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const dryRun = req.nextUrl.searchParams.get('dry_run') === '1';
  const { data, error } = await getSupabase()
    .from('trading_mandates')
    .select('*')
    .eq('broker', 'hyperliquid')
    .eq('status', 'active')
    .not('hl_agent_secret', 'is', null)
    .not('hl_wallet_address', 'is', null);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const out: any[] = [];
  for (const m of (data || []) as Mandate[]) {
    let pk: string | null = null;
    try { pk = decryptSecret((m as any).hl_agent_secret); } catch { /* undecryptable */ }
    const st = await checkHlAgent(String((m as any).hl_wallet_address), pk);
    const days = daysLeft(st.validUntil);
    let alert: string | null = null;
    if (!st.error && st.agent && !st.approved) {
      alert = `⚠️ <b>${m.name}</b>: trading key expired or replaced — Hyperliquid no longer recognizes API wallet ${st.agent}. New entries will fail; stops already on Hyperliquid still work.\n${AGENT_FIX_STEPS}`;
    } else if (st.approved && days != null && days <= AGENT_EXPIRY_WARN_DAYS) {
      alert = `⏳ <b>${m.name}</b>: trading key (API wallet ${st.agent?.slice(0, 6)}…${st.agent?.slice(-4)}) expires in ${Math.max(days, 0)}d on ${new Date(st.validUntil!).toISOString().slice(0, 10)}.\n${AGENT_FIX_STEPS}`;
    }
    if (alert && !dryRun) await notifyMandate(m, alert);
    out.push({ mandate: m.id, name: m.name, agent: st.agent, approved: st.approved, validUntil: st.validUntil, days, error: st.error, alerted: !!alert && !dryRun });
  }
  return NextResponse.json({ ok: true, dry_run: dryRun, mandates: out });
}
