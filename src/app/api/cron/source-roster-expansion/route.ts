import { NextRequest, NextResponse } from 'next/server';
import { expandSourceRoster } from '@/lib/source-roster-expansion';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const CHANNEL = '1526649044775211059'; // #myjunto-benji

// Weekly: track the accounts our trusted sources endorse most. ?dry=1 previews without adding.
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: 'Cron not configured' }, { status: 500 });
  if (req.headers.get('authorization') !== `Bearer ${secret}`) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const dry = new URL(req.url).searchParams.get('dry') === '1';
  try {
    const r = await expandSourceRoster({ apply: !dry });
    const token = process.env.DISCORD_BOT_TOKEN;
    if (token && !dry && (r.added.length || r.candidates.length)) {
      const lines = r.candidates.slice(0, 10).map((c) => `• @${c.handle} — ${c.voters.length} trusted sources (${c.rtVoters} RT): ${c.voters.slice(0, 4).map((v) => '@' + v).join(', ')}${r.added.includes(c.handle) ? ' ✅ now tracked' : ''}`);
      await fetch(`https://discord.com/api/v10/channels/${CHANNEL}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'myJunto-Roster (https://myjunto.xyz, 1.0)' },
        body: JSON.stringify({ content: `**Weekly source roster expansion** — added ${r.added.length}, ${r.skipped.length} over the cap/held.\n${lines.join('\n')}` }),
      }).catch(() => {});
    }
    return NextResponse.json({ ok: true, ...r });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: String(e?.message || e) }, { status: 500 });
  }
}
