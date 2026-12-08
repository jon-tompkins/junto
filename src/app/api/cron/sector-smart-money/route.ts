import { NextRequest, NextResponse } from 'next/server';
import { rotateSectorJuntos, formatRotationChangelog } from '@/lib/sector-smart-money';
import { withCronAlert } from '@/lib/cron-alert';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const CHANNEL = '1526649044775211059'; // #myjunto-benji

// Weekly (Sun): re-rank the Crypto / Tech / Biotech / Equity Smart Money juntos from in-sector
// track records and post the in/out changelog. ?dry=1 previews without writing.
async function handler(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: 'Cron not configured' }, { status: 500 });
  if (req.headers.get('authorization') !== `Bearer ${secret}`) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const dry = req.nextUrl.searchParams.get('dry') === '1';
  try {
    const results = await rotateSectorJuntos({ apply: !dry });
    const token = process.env.DISCORD_BOT_TOKEN;
    if (token && !dry) {
      await fetch(`https://discord.com/api/v10/channels/${CHANNEL}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'myJunto-SmartMoney (https://myjunto.xyz, 1.0)' },
        body: JSON.stringify({ content: formatRotationChangelog(results, false), allowed_mentions: { parse: [] } }),
      }).catch(() => {});
    }
    return NextResponse.json({ ok: true, dry, results: results.map((r) => ({ ...r, roster: r.roster.map((x) => ({ handle: x.handle, score: x.score, effective: x.effective, avg_alpha_pct: x.avg_alpha_pct })) })) });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export const GET = withCronAlert('/api/cron/sector-smart-money', handler);
